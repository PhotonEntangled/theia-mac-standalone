(async function () {
  if (window.__aletheiaSweepRunning) {
    console.warn("[THEIA-SWEEP] Already running.");
    return;
  }
  window.__aletheiaSweepRunning = true;
  window.__aletheiaSweepStop = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const opts = (window.__aletheiaSweepOpts && typeof window.__aletheiaSweepOpts === "object")
    ? window.__aletheiaSweepOpts
    : {};
  const channelFilter = Array.isArray(opts.channelFilter)
    ? opts.channelFilter.map((s) => String(s || "").toLowerCase().trim()).filter(Boolean)
    : [];
  const maxMessages = Number.isFinite(Number(opts.maxMessages)) && Number(opts.maxMessages) > 0
    ? Number(opts.maxMessages)
    : 1500;
  const maxSteps = Number.isFinite(Number(opts.maxSteps)) && Number(opts.maxSteps) > 0
    ? Number(opts.maxSteps)
    : 260;
  const stallLimit = Number.isFinite(Number(opts.stallLimit)) && Number(opts.stallLimit) > 0
    ? Number(opts.stallLimit)
    : 5;
  const outputFilename = (typeof opts.outputFilename === "string" && opts.outputFilename.trim())
    ? opts.outputFilename.trim()
    : "aletheia-discord-full-server-export.json";

  const parts = location.pathname.split("/").filter(Boolean);
  if (parts[0] !== "channels" || !parts[1] || parts[1] === "@me") {
    alert("Open a Discord server channel (not DMs) before running THEIA Sweep.");
    window.__aletheiaSweepRunning = false;
    return;
  }
  const guildId = parts[1];
  const guildNameEl =
    document.querySelector('[class*="guildName"]') ||
    document.querySelector('header h1') ||
    document.querySelector('nav[aria-label] h1, nav[aria-label] h2');
  const guildName = (guildNameEl && guildNameEl.textContent ? guildNameEl.textContent.trim() : "") || `guild-${guildId}`;

  // Floating status badge
  const oldBadge = document.getElementById("theia-sweep-badge");
  if (oldBadge) oldBadge.remove();
  const badge = document.createElement("div");
  badge.id = "theia-sweep-badge";
  badge.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:999999;background:#0b1220;color:#e2e8f0;border:1px solid #22d3ee;border-radius:8px;padding:10px 12px;font:12px/1.4 monospace;box-shadow:0 6px 24px rgba(0,0,0,0.45);max-width:340px;";
  const statusLine = document.createElement("div");
  statusLine.textContent = "THEIA Sweep: discovering channels...";
  const stopBtn = document.createElement("button");
  stopBtn.textContent = "Stop & Download Now";
  stopBtn.style.cssText =
    "margin-top:6px;background:#ef4444;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font:11px monospace;";
  stopBtn.onclick = () => {
    window.__aletheiaSweepStop = true;
    stopBtn.textContent = "Stopping...";
    stopBtn.disabled = true;
  };
  badge.appendChild(statusLine);
  badge.appendChild(stopBtn);
  document.body.appendChild(badge);

  const setStatus = (titleTag, badgeText) => {
    document.title = titleTag;
    statusLine.textContent = badgeText;
  };

  // Discover channels in left sidebar
  const sidebarScroller =
    document.querySelector('[data-list-id="channels"]') ||
    document.querySelector('nav[aria-label*="Channels"] [class*="scroller"]') ||
    document.querySelector('nav[aria-label*="channels"] [class*="scroller"]');

  const channelMap = new Map();
  const collectVisibleChannels = () => {
    const anchors = document.querySelectorAll(`a[href^="/channels/${guildId}/"]`);
    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const m = href.match(new RegExp(`^/channels/${guildId}/(\\d+)$`));
      if (!m) continue;
      const cid = m[1];
      const aria = (a.getAttribute("aria-label") || "").toLowerCase();
      if (aria.includes("voice") || aria.includes("stage") || aria.includes("video")) continue;
      if (!channelMap.has(cid)) {
        const rawName = (a.textContent || aria || cid).replace(/\s+/g, " ").trim();
        channelMap.set(cid, {
          channelId: cid,
          channelName: rawName.slice(0, 80) || cid,
          href,
        });
      }
    }
  };

  collectVisibleChannels();
  if (sidebarScroller) {
    const origTop = sidebarScroller.scrollTop;
    sidebarScroller.scrollTop = 0;
    await sleep(300);
    collectVisibleChannels();
    const maxS = sidebarScroller.scrollHeight || 0;
    const step = Math.max(200, Math.floor((sidebarScroller.clientHeight || 500) * 0.75));
    for (let y = 0; y <= maxS; y += step) {
      sidebarScroller.scrollTop = y;
      await sleep(220);
      collectVisibleChannels();
    }
    sidebarScroller.scrollTop = origTop;
    await sleep(250);
  }

  const allChannels = Array.from(channelMap.values());
  const channels = channelFilter.length > 0
    ? allChannels.filter((c) => {
        const hay = `${c.channelName} ${c.channelId}`.toLowerCase();
        return channelFilter.some((f) => hay.includes(f));
      })
    : allChannels;
  setStatus(`[THEIA-SWEEP START ${channels.length}ch]`, `THEIA Sweep: 0/${channels.length} channels found`);

  const findChannelLink = async (href) => {
    let el = document.querySelector(`a[href="${href}"]`);
    if (el) return el;
    if (sidebarScroller) {
      const maxS = sidebarScroller.scrollHeight || 0;
      const step = Math.max(200, Math.floor((sidebarScroller.clientHeight || 500) * 0.75));
      for (let y = 0; y <= maxS; y += step) {
        sidebarScroller.scrollTop = y;
        await sleep(160);
        el = document.querySelector(`a[href="${href}"]`);
        if (el) return el;
      }
    }
    return null;
  };

  const findMessageScroller = () => {
    const list = document.querySelector('[data-list-id="chat-messages"]');
    let cur = list ? list.parentElement : null;
    while (cur && cur !== document.body) {
      const style = getComputedStyle(cur);
      if ((style.overflowY === "scroll" || style.overflowY === "auto") && cur.scrollHeight >= cur.clientHeight) {
        return cur;
      }
      cur = cur.parentElement;
    }
    const sample = document.querySelector('[id^="chat-messages-"]');
    cur = sample ? sample.parentElement : null;
    while (cur && cur !== document.body) {
      if (cur.scrollHeight > cur.clientHeight + 20) return cur;
      cur = cur.parentElement;
    }
    return null;
  };

  const extractVisibleMessages = (msgMap) => {
    const items = Array.from(document.querySelectorAll('[id^="chat-messages-"]'));
    let lastAuthor = "";
    let added = 0;
    for (const el of items) {
      const rawId = el.id || "";
      const idMatch = rawId.match(/(\d+)$/);
      const msgId = idMatch ? idMatch[1] : rawId;
      const authorEl = el.querySelector('[class*="username"]');
      if (authorEl && authorEl.textContent && authorEl.textContent.trim()) {
        lastAuthor = authorEl.textContent.trim();
      }
      const author = lastAuthor || "Unknown";
      const timeEl = el.querySelector("time");
      const timestamp = (timeEl && (timeEl.getAttribute("datetime") || timeEl.textContent || "").trim()) || "";
      const replyEl = el.querySelector('[class*="repliedMessage"]');
      const replyTo = replyEl && replyEl.textContent ? replyEl.textContent.replace(/\s+/g, " ").trim().slice(0, 200) : "";
      const contentEl = el.querySelector(`[id^="message-content-"]`);
      const content = contentEl ? (contentEl.innerText || contentEl.textContent || "").trim() : "";

      const links = [];
      for (const a of el.querySelectorAll('a[href^="http"]')) {
        const u = a.getAttribute("href") || "";
        if (!u || u.includes("/avatars/") || u.includes("/emojis/")) continue;
        if (!links.includes(u)) links.push(u);
      }

      const attachments = [];
      for (const att of el.querySelectorAll('a[class*="filenameLink"], [class*="attachment"] a[href]')) {
        const name = (att.textContent || "").trim();
        const url = att.getAttribute("href") || "";
        const entry = name && url ? `${name} (${url})` : name || url;
        if (entry && !attachments.includes(entry)) attachments.push(entry);
      }

      const embeds = [];
      for (const emb of el.querySelectorAll('[class*="embedWrapper"], article')) {
        const t = emb.querySelector('[class*="embedTitle"]')?.textContent?.trim() || "";
        const d = emb.querySelector('[class*="embedDescription"]')?.textContent?.trim() || "";
        const combined = [t, d].filter(Boolean).join(" — ").slice(0, 400);
        if (combined && !embeds.includes(combined)) embeds.push(combined);
      }

      if (!content && links.length === 0 && attachments.length === 0 && embeds.length === 0) continue;

      if (!msgMap.has(msgId)) added += 1;
      msgMap.set(msgId, {
        id: msgId,
        author,
        timestamp,
        ...(replyTo ? { replyTo } : {}),
        content,
        links,
        attachments,
        embeds,
      });
    }
    return added;
  };

  const exportedChannels = [];
  let totalMessages = 0;

  for (let idx = 0; idx < channels.length; idx++) {
    if (window.__aletheiaSweepStop) break;
    const ch = channels[idx];
    setStatus(
      `[THEIA-SWEEP ${idx + 1}/${channels.length} #${ch.channelName} ${totalMessages}msgs]`,
      `THEIA Sweep: ${idx + 1}/${channels.length} #${ch.channelName} (${totalMessages} msgs)`
    );

    const linkEl = await findChannelLink(ch.href);
    if (!linkEl) continue;
    linkEl.click();
    await sleep(1250);

    const scroller = findMessageScroller();
    const msgMap = new Map();
    let reachedTop = false;
    let capped = false;

    const hasStartBanner = () => {
      const list = document.querySelector('[data-list-id="chat-messages"]');
      const first = list ? list.firstElementChild : null;
      const txt = first ? (first.textContent || "") : "";
      return /Welcome to #|This is the start of the/i.test(txt);
    };

    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      await sleep(500);
      extractVisibleMessages(msgMap);

      let zeroNewAtTop = 0;
      let stallCount = 0;
      for (let step = 0; step < maxSteps; step++) {
        if (window.__aletheiaSweepStop) break;
        if (msgMap.size >= maxMessages) {
          capped = true;
          break;
        }
        if (hasStartBanner()) {
          reachedTop = true;
          break;
        }
        const prevTop = scroller.scrollTop;
        const jump = Math.max(300, Math.floor((scroller.clientHeight || 600) * 0.78));
        const nextTop = Math.max(0, prevTop - jump);
        scroller.scrollTop = nextTop;
        await sleep(nextTop < 200 ? 1100 : 520);

        const added = extractVisibleMessages(msgMap);
        if (hasStartBanner()) {
          reachedTop = true;
          break;
        }
        if (scroller.scrollTop <= 2) {
          if (added === 0) zeroNewAtTop += 1;
          else zeroNewAtTop = 0;
          if (zeroNewAtTop >= 4) {
            reachedTop = true;
            break;
          }
        } else if (added === 0 && Math.abs(scroller.scrollTop - prevTop) < 2) {
          // Nudge down then back up to wake Discord's lazy-load observer
          scroller.scrollTop = Math.min(scroller.scrollHeight, prevTop + 180);
          await sleep(350);
          scroller.scrollTop = Math.max(0, prevTop - jump);
          await sleep(1200);
          const retryAdded = extractVisibleMessages(msgMap);
          if (retryAdded === 0 && Math.abs(scroller.scrollTop - prevTop) < 2) {
            stallCount += 1;
            if (stallCount >= stallLimit) break;
          } else {
            stallCount = 0;
          }
        } else {
          stallCount = 0;
        }

        if (step % 5 === 0) {
          setStatus(
            `[THEIA-SWEEP ${idx + 1}/${channels.length} #${ch.channelName} ${totalMessages + msgMap.size}msgs]`,
            `THEIA Sweep: ${idx + 1}/${channels.length} #${ch.channelName} (+${msgMap.size} msgs)`
          );
        }
      }
    } else {
      extractVisibleMessages(msgMap);
    }

    const sortedMsgs = Array.from(msgMap.values()).sort((a, b) => {
      try {
        const ba = BigInt(a.id);
        const bb = BigInt(b.id);
        return ba < bb ? -1 : ba > bb ? 1 : 0;
      } catch {
        return String(a.id).localeCompare(String(b.id));
      }
    });

    totalMessages += sortedMsgs.length;
    exportedChannels.push({
      channelId: ch.channelId,
      channelName: ch.channelName,
      reachedTop,
      capped,
      messageCount: sortedMsgs.length,
      messages: sortedMsgs,
    });
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    guildId,
    guildName,
    channelCount: exportedChannels.length,
    totalMessages,
    channels: exportedChannels,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = outputFilename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 5000);

  badge.style.borderColor = "#34d399";
  stopBtn.style.display = "none";
  setStatus(
    `[THEIA-SWEEP DONE ${exportedChannels.length}ch ${totalMessages}msgs]`,
    `DONE: ${exportedChannels.length} channels, ${totalMessages} messages downloaded.`
  );
  window.__aletheiaSweepOpts = null;
  window.__aletheiaSweepRunning = false;
})();
