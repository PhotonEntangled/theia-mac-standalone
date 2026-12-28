#!/usr/bin/env python3
"""
Ingest a multi-channel Discord DOM export JSON into THEIA-Vault/Sources/discord/
via the local HUD API (/api/aletheia/research/discord) and generate an AI_PROPOSED
Master Server Synthesis.
"""

import argparse
import datetime
import json
from pathlib import Path
import re
import shutil
import sys
import urllib.error
import urllib.request


DOWNLOADS = Path.home() / "Downloads"
ARCHIVE_DIR = Path.home() / ".aletheia" / "discord-exports"
VAULT_DISCORD_DIR = Path(r"C:\Projects\Aletheia Nexus\THEIA-Vault\Sources\discord")
HUD_IMPORT_URL = "http://127.0.0.1:3000/api/aletheia/research/discord"


def find_latest_export() -> Path:
    candidates = sorted(
        DOWNLOADS.glob("aletheia-discord-full-server-export*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not candidates:
        raise FileNotFoundError(f"No aletheia-discord-full-server-export*.json found in {DOWNLOADS}")
    return candidates[0]


def sanitize_utf8(text: str) -> str:
    return text.encode("utf-8", errors="replace").decode("utf-8")


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s[:48] or "channel"


def format_message_for_import(m: dict) -> dict:
    parts = [str(m.get("content") or "").strip()]
    if m.get("replyTo"):
        parts.append(f"[Replying to: {m['replyTo']}]")
    if m.get("links"):
        parts.append("[Links: " + " | ".join(m["links"]) + "]")
    if m.get("attachments"):
        parts.append("[Attachments: " + " | ".join(m["attachments"]) + "]")
    if m.get("embeds"):
        parts.append("[Embeds: " + " | ".join(m["embeds"]) + "]")
    return {
        "id": str(m.get("id") or ""),
        "author": {"name": str(m.get("author") or "Unknown")},
        "timestamp": str(m.get("timestamp") or ""),
        "content": "\n".join(p for p in parts if p).strip(),
    }


def post_import(payload: dict) -> dict:
    data = sanitize_utf8(json.dumps(payload, ensure_ascii=False)).encode("utf-8")
    req = urllib.request.Request(
        HUD_IMPORT_URL,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=95) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _snowflake_key(msg: dict) -> tuple[int, str]:
    mid = str(msg.get("id") or "")
    try:
        return (0, f"{int(mid):024d}")
    except ValueError:
        return (1, mid)


def merge_channel_records(base_ch: dict, new_ch: dict) -> dict:
    by_id: dict[str, dict] = {}
    for m in base_ch.get("messages") or []:
        mid = str(m.get("id") or "")
        if mid:
            by_id[mid] = m
    for m in new_ch.get("messages") or []:
        mid = str(m.get("id") or "")
        if mid:
            by_id[mid] = m
    merged_msgs = sorted(by_id.values(), key=_snowflake_key)
    return {
        "channelId": new_ch.get("channelId") or base_ch.get("channelId"),
        "channelName": new_ch.get("channelName") or base_ch.get("channelName"),
        "reachedTop": bool(new_ch.get("reachedTop")) or bool(base_ch.get("reachedTop")),
        "capped": bool(new_ch.get("capped")),
        "messageCount": len(merged_msgs),
        "messages": merged_msgs,
    }


def merge_exports(base_raw: dict, deep_raw: dict) -> dict:
    base_channels = list(base_raw.get("channels") or [])
    deep_by_id = {str(c.get("channelId") or ""): c for c in (deep_raw.get("channels") or [])}
    merged_channels = []
    seen = set()
    for ch in base_channels:
        cid = str(ch.get("channelId") or "")
        if cid in deep_by_id:
            merged_channels.append(merge_channel_records(ch, deep_by_id[cid]))
            seen.add(cid)
        else:
            merged_channels.append(ch)
            seen.add(cid)
    for cid, ch in deep_by_id.items():
        if cid not in seen:
            merged_channels.append(ch)
    total_msgs = sum(len(c.get("messages") or []) for c in merged_channels)
    return {
        "exportedAt": deep_raw.get("exportedAt") or base_raw.get("exportedAt"),
        "guildId": deep_raw.get("guildId") or base_raw.get("guildId"),
        "guildName": deep_raw.get("guildName") or base_raw.get("guildName"),
        "channelCount": len(merged_channels),
        "totalMessages": total_msgs,
        "channels": merged_channels,
    }


def sample_chronological_windows(rich_msgs: list[dict], max_windows: int = 5, win_size: int = 135, max_chars: int = 21000) -> list[list[dict]]:
    filtered = [
        m for m in rich_msgs
        if len(str(m.get("content") or "").strip()) >= 15 or "[Links:" in str(m.get("content") or "") or "[Attachments:" in str(m.get("content") or "")
    ]
    pool = filtered if len(filtered) >= 20 else rich_msgs
    if len(pool) <= 160:
        return [pool]
    n_win = min(max_windows, max(2, (len(pool) + win_size - 1) // win_size))
    windows: list[list[dict]] = []
    span = max(1, len(pool) - win_size)
    for i in range(n_win):
        start = 0 if n_win == 1 else round(i * span / (n_win - 1))
        chunk = pool[start:start + win_size]
        # Trim chunk to fit compiler character budget
        trimmed: list[dict] = []
        chars = 0
        for m in chunk:
            c_len = len(json.dumps(m, ensure_ascii=False))
            if trimmed and chars + c_len > max_chars:
                break
            trimmed.append(m)
            chars += c_len
        if trimmed:
            windows.append(trimmed)
    return windows


def merge_compiled_directives(
    cname: str,
    cid: str,
    guild_id: str,
    total_msgs: int,
    date_span: str,
    results: list[dict],
) -> tuple[str, int, int, list[str], list[str]]:
    """Deterministically merge N window directive outputs in code (zero second LLM call)."""
    seen_lines: set[str] = set()
    quotes: list[str] = []
    leads: list[str] = []
    claims: list[str] = []
    other_bullets: list[str] = []
    first_file = ""
    total_q = 0
    total_l = 0

    for idx, res in enumerate(results, start=1):
        d = res.get("directive") or {}
        if not first_file and d.get("fileName"):
            first_file = str(d.get("fileName"))
        total_q += int(d.get("quotesCount") or 0)
        total_l += int(d.get("leadsCount") or 0)
        md = str(d.get("markdown") or "")
        for raw_line in md.splitlines():
            line = raw_line.strip()
            if not line or line in seen_lines:
                continue
            if line.startswith("- [ ] "):
                seen_lines.add(line)
                leads.append(line[6:].strip())
            elif line.startswith("- **Claim:**"):
                seen_lines.add(line)
                claims.append(line[2:].strip())
            elif line.startswith("> ") or '"[' in line or line.startswith("- **Quote"):
                seen_lines.add(line)
                quotes.append(line)
            elif line.startswith("- ") and len(line) > 12:
                seen_lines.add(line)
                other_bullets.append(line)

    merged_name = first_file or f"2026-12-18-orthodox-discord-deep-{slugify(cname)}-{cid[:8]}-directive.md"
    lines = [
        "---",
        "source_type: discord",
        f'source_id: "discord-{guild_id}-{cid}"',
        f'title: "Orthodox Discord Deep Export — #{cname} (RC-D1..RC-D6)"',
        f'author_or_channel: "#{cname}"',
        "target_graph: DebateMap",
        "editorial_state: AI_PROPOSED",
        f'compiled_at: "{datetime.datetime.now(datetime.timezone.utc).isoformat()}"',
        "---",
        "",
        f"# Deep Discord Research Directive: #{cname}",
        "",
        f"> **Gate A (`AI_PROPOSED`):** Deterministically merged across {len(results)} chronological windows ({total_msgs} messages, {date_span}). All patristic citations remain `[LEAD, UNVERIFIED]` until checked at zero remove.",
        "",
        "## 1. Frontier Claims & Contentions (`RC-D2` / `RC-D4`)",
        *(claims and [f"- {c}" for c in claims] or ["- _None extracted._"]),
        "",
        "## 2. Primary Citations to Verify at Zero Remove (`RC-D1`, `LEAD, UNVERIFIED`)",
        *(leads and [f"- [ ] {l}" for l in leads] or ["- _None extracted._"]),
        "",
        "## 3. Captured Quotes & Context",
        *(quotes[:80] if quotes else ["- _See window captures in archive._"]),
        "",
        "## 4. Additional Extracted Notes",
        *(other_bullets[:60] if other_bullets else ["- _None._"]),
        "",
    ]
    (VAULT_DISCORD_DIR / merged_name).write_text(sanitize_utf8("\n".join(lines)), encoding="utf-8")
    return merged_name, max(total_q, len(quotes)), max(total_l, len(leads)), leads, claims


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingest Discord DOM export JSON into THEIA-Vault.")
    parser.add_argument("export_path", nargs="?", default="", help="Path to export JSON (default: latest in Downloads).")
    parser.add_argument("--merge-with", default="", help="Base export JSON to merge deepened channels into.")
    parser.add_argument("--only-channels", default="", help="Comma-separated channel substrings to (re)compile.")
    parser.add_argument("--synthesis-name", default="2026-12-18-charitable-apostolic-master-synthesis.md", help="Output filename for Master Synthesis.")
    args = parser.parse_args()

    export_path = Path(args.export_path) if args.export_path else find_latest_export()
    raw = json.loads(export_path.read_text(encoding="utf-8"))
    if args.merge_with:
        base_raw = json.loads(Path(args.merge_with).read_text(encoding="utf-8"))
        raw = merge_exports(base_raw, raw)

    only_filter = [c.strip().lower() for c in args.only_channels.split(",") if c.strip()]

    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    VAULT_DISCORD_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = ARCHIVE_DIR / f"server-export-{stamp}.json"
    shutil.copy2(export_path, backup_path)

    guild_id = str(raw.get("guildId") or "")
    guild_name = str(raw.get("guildName") or "Charitable Apostolic Christian Discussion")
    channels = raw.get("channels") or []

    rows = []
    all_links: list[tuple[str, str, str]] = []
    all_attachments: list[tuple[str, str, str]] = []
    all_leads: list[tuple[str, str]] = []
    all_contentions: list[tuple[str, str]] = []

    for ch in channels:
        cname = str(ch.get("channelName") or ch.get("channelId") or "unknown")
        cid = str(ch.get("channelId") or "")
        msgs = ch.get("messages") or []
        reached_top = bool(ch.get("reachedTop"))
        capped = bool(ch.get("capped"))

        # Write clean per-channel archives
        slug = slugify(cname)
        (ARCHIVE_DIR / f"{slug}-{cid}.json").write_text(sanitize_utf8(json.dumps(ch, indent=2, ensure_ascii=False)), encoding="utf-8")

        for m in msgs:
            author = str(m.get("author") or "Unknown")
            for u in m.get("links") or []:
                all_links.append((cname, author, u))
            for att in m.get("attachments") or []:
                all_attachments.append((cname, author, att))

        if not msgs:
            rows.append({
                "channel": cname,
                "messages": 0,
                "reachedTop": reached_top,
                "dateSpan": "empty",
                "links": 0,
                "attachments": 0,
                "directive": "skipped (empty)",
                "quotes": 0,
                "leads": 0,
            })
            continue

        ts_list = [str(m.get("timestamp") or "") for m in msgs if m.get("timestamp")]
        date_span = f"{ts_list[0][:10]} .. {ts_list[-1][:10]}" if ts_list else "unknown"
        ch_links = sum(len(m.get("links") or []) for m in msgs)
        ch_atts = sum(len(m.get("attachments") or []) for m in msgs)

        rich_msgs = [format_message_for_import(m) for m in msgs]
        should_compile = (not only_filter) or any(f in cname.lower() or f in slug for f in only_filter)

        directive_file = "skipped (unchanged)"
        quotes_cnt = 0
        leads_cnt = 0
        if not should_compile:
            existing = (
                sorted(VAULT_DISCORD_DIR.glob(f"*{slug}-rc-*-directive.md"), key=lambda p: p.stat().st_mtime, reverse=True)
                or sorted(VAULT_DISCORD_DIR.glob(f"*{slug}-*-directive.md"), key=lambda p: p.stat().st_mtime, reverse=True)
                or sorted(VAULT_DISCORD_DIR.glob(f"*{slug[:18]}*-directive.md"), key=lambda p: p.stat().st_mtime, reverse=True)
            )
            if existing:
                directive_file = existing[0].name
                md_txt = existing[0].read_text(encoding="utf-8", errors="ignore")
                for line in md_txt.splitlines():
                    if line.startswith("- [ ] "):
                        all_leads.append((cname, line[6:].strip()))
                        leads_cnt += 1
                    elif line.startswith("- **Claim:**"):
                        all_contentions.append((cname, line[2:].strip()))
        else:
            windows = sample_chronological_windows(rich_msgs)
            try:
                if len(windows) == 1:
                    res = post_import({
                        "action": "import",
                        "guildId": guild_id,
                        "channelId": cid,
                        "channelName": cname,
                        "topic": f"Orthodox Discord Full Export — #{cname} (RC-D1..RC-D6)",
                        "text": json.dumps({"messages": windows[0]}, ensure_ascii=False),
                        "compileDirective": True,
                    })
                    d = res.get("directive") or {}
                    directive_file = str(d.get("fileName") or "none")
                    quotes_cnt = int(d.get("quotesCount") or 0)
                    leads_cnt = int(d.get("leadsCount") or 0)
                    md = str(d.get("markdown") or "")
                    for line in md.splitlines():
                        if line.startswith("- [ ] "):
                            all_leads.append((cname, line[6:].strip()))
                        elif line.startswith("- **Claim:**"):
                            all_contentions.append((cname, line[2:].strip()))
                else:
                    win_results = []
                    for w_idx, w_msgs in enumerate(windows, start=1):
                        res = post_import({
                            "action": "import",
                            "guildId": guild_id,
                            "channelId": cid,
                            "channelName": cname,
                            "topic": f"Orthodox Discord Deep Export W{w_idx}/{len(windows)} — #{cname} (RC-D1..RC-D6)",
                            "text": json.dumps({"messages": w_msgs}, ensure_ascii=False),
                            "compileDirective": True,
                        })
                        win_results.append(res)
                    directive_file, quotes_cnt, leads_cnt, ch_leads, ch_claims = merge_compiled_directives(
                        cname, cid, guild_id, len(msgs), date_span, win_results
                    )
                    for l in ch_leads:
                        all_leads.append((cname, l))
                    for c in ch_claims:
                        all_contentions.append((cname, c))
            except Exception as exc:
                directive_file = f"error: {exc}"

        print(f"[{cname}] msgs={len(msgs)} top={reached_top} -> {directive_file} (quotes={quotes_cnt}, leads={leads_cnt})", flush=True)
        rows.append({
            "channel": cname,
            "messages": len(msgs),
            "reachedTop": reached_top,
            "capped": capped,
            "dateSpan": date_span,
            "links": ch_links,
            "attachments": ch_atts,
            "directive": directive_file,
            "quotes": quotes_cnt,
            "leads": leads_cnt,
        })

    # Write Master Server Synthesis
    synth_path = VAULT_DISCORD_DIR / args.synthesis_name
    lines = [
        "---",
        "source_type: discord",
        f'source_id: "guild-{guild_id}-master-synthesis"',
        f'title: "{guild_name} — Master Server Synthesis (RC-D1..RC-D6)"',
        'author_or_channel: "all-public-channels"',
        "target_graph: DebateMap",
        "editorial_state: AI_PROPOSED",
        f'compiled_at: "{datetime.datetime.now(datetime.timezone.utc).isoformat()}"',
        "---",
        "",
        f"# Master Discord Research Synthesis: {guild_name}",
        "",
        "> **Gate A (`AI_PROPOSED`):** Automatically synthesized from read-only DOM export. All patristic citations remain `[LEAD, UNVERIFIED]` until checked at zero remove.",
        "",
        f"- **Export Backup:** `{backup_path}`",
        f"- **Channels Swept:** {len(rows)} | **Total Messages:** {sum(r['messages'] for r in rows)}",
        "",
        "## 1. Channel Coverage Table",
        "| Channel | Messages | Top Reached | Date Span | Links | Attachments | Compiled Directive |",
        "|---|---:|:---:|---|---:|---:|---|",
    ]
    for r in rows:
        top_str = "Yes" if r["reachedTop"] else ("Capped" if r.get("capped") else "Partial")
        lines.append(
            f"| `#{r['channel']}` | {r['messages']} | {top_str} | {r['dateSpan']} | {r['links']} | {r['attachments']} | `{r['directive']}` |"
        )

    lines.extend(["", "## 2. Extracted External Links (`RC-D3`)"])
    if all_links:
        seen_u = set()
        for cname, author, u in all_links:
            if u in seen_u:
                continue
            seen_u.add(u)
            lines.append(f"- `[#{cname}]` ({author}): {u}")
    else:
        lines.append("- _None captured._")

    lines.extend(["", "## 3. Shared Attachments & Books (`RC-D3`)"])
    if all_attachments:
        for cname, author, att in all_attachments[:120]:
            lines.append(f"- `[#{cname}]` ({author}): {att}")
    else:
        lines.append("- _None captured._")

    lines.extend(["", "## 4. Primary Citations to Verify at Zero Remove (`RC-D1`, `LEAD, UNVERIFIED`)"])
    if all_leads:
        for cname, lead in all_leads[:200]:
            lines.append(f"- [ ] `[#{cname}]` {lead}")
    else:
        lines.append("- _None extracted._")

    lines.extend(["", "## 5. Frontier Contentions & Debby Targets (`RC-D2` / `RC-D4`)"])
    if all_contentions:
        for cname, cont in all_contentions[:150]:
            lines.append(f"- `[#{cname}]` {cont}")
    else:
        lines.append("- _None extracted._")

    synth_path.write_text(sanitize_utf8("\n".join(lines) + "\n"), encoding="utf-8")
    print(f"MASTER_SYNTHESIS={synth_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
