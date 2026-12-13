import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ReaderDirectiveSchema,
  WidgetCardPayloadSchema,
  buildHighlightPassageDirective,
  buildOpenSourceDirective,
  buildShowWidgetCardDirective,
  buildSuggestNextInquiriesDirective,
  buildZoomToRegionDirective,
  extractReadableArticle,
  fetchReadableArticle,
  getReaderDocument,
  isPrivateOrReservedIp,
  listReaderDocuments,
  readBoundedVaultNote,
  readReaderVaultNote,
  resolveReaderVaultPath,
  saveReaderDocument,
  validateReaderUrl,
  type ReaderDirective,
} from './aletheia-reader.js';
import { executeTheiaTool, type ToolExecutionContext } from './aletheia-tools.js';
import { broadcastReaderDirective } from './aletheia-gateway.js';

describe('aletheia-reader: Zod 4 widget card & directive validation', () => {
  it('validates all 4 core widget cards', () => {
    const term = WidgetCardPayloadSchema.safeParse({
      cardType: 'term_definition',
      term: 'Energeia',
      originalScript: 'ἐνέργεια',
      summary: 'Uncreated divine activity distinguishable from divine essence (ousia).',
      nuance: 'Central to Gregory Palamas in the Triads.',
      vaultLinks: [{ title: 'Palamism', qmdPath: 'Theology/Palamism.md' }],
    });
    expect(term.success).toBe(true);

    const quote = WidgetCardPayloadSchema.safeParse({
      cardType: 'primary_source_quote',
      work: 'Triads in Defense of the Holy Hesychasts',
      author: 'St. Gregory Palamas',
      citation: 'Triads I.3.23',
      quote: 'God is both wholly unknowable in essence and truly participated in His energies.',
    });
    expect(quote.success).toBe(true);

    const bio = WidgetCardPayloadSchema.safeParse({
      cardType: 'thinker_bio',
      name: 'St. Maximus the Confessor',
      era: '580–662 AD',
      tradition: 'Byzantine Patristic Philosophy',
      coreThesis: 'Logos-logoi cosmology uniting creation in Christ without pantheism.',
      keyWorks: ['Ambigua', 'Mystagogia'],
    });
    expect(bio.success).toBe(true);

    const cmp = WidgetCardPayloadSchema.safeParse({
      cardType: 'argument_comparison',
      topic: 'Essence-Energies Distinction',
      positions: [
        {
          thinker: 'Gregory Palamas',
          claim: 'Real distinction between ousia and energeia preserves true theosis.',
          keyPremise: 'Creatures cannot partake of divine essence yet truly partake of God.',
        },
        {
          thinker: 'Barlaam of Calabria',
          claim: 'Only created grace can mediate between God and creatures.',
          keyPremise: 'Absolute divine simplicity precludes any real distinction in God.',
        },
      ],
      crux: 'Whether real distinction in God entails composition.',
    });
    expect(cmp.success).toBe(true);
  });

  it('rejects malformed widget cards and out-of-range inquiry counts', () => {
    const badCard = WidgetCardPayloadSchema.safeParse({
      cardType: 'argument_comparison',
      topic: 'Too few positions',
      positions: [{ thinker: 'Only One', claim: 'A', keyPremise: 'B' }],
      crux: 'Missing second position',
    });
    expect(badCard.success).toBe(false);

    const badBio = WidgetCardPayloadSchema.safeParse({
      cardType: 'thinker_bio',
      name: 'No Works',
      era: 'Ancient',
      tradition: 'Stoic',
      coreThesis: 'Virtue is the sole good.',
      keyWorks: [],
    });
    expect(badBio.success).toBe(false);

    const badInquiries = buildSuggestNextInquiriesDirective(
      { inquiries: [{ label: 'Only one', prompt: 'Just one' }] },
      'run-1',
    );
    expect(badInquiries.ok).toBe(false);
  });

  it('builds valid directives for all 5 reader tools', () => {
    const d1 = buildOpenSourceDirective({ url: 'https://example.org/essay', title: 'Essay' }, 'turn-1');
    expect(d1.ok).toBe(true);
    if (d1.ok) expect(ReaderDirectiveSchema.safeParse(d1.directive).success).toBe(true);

    const d2 = buildHighlightPassageDirective({ quote: 'Cogito ergo sum', page: 2 }, 'turn-1');
    expect(d2.ok).toBe(true);
    if (d2.ok) expect(ReaderDirectiveSchema.safeParse(d2.directive).success).toBe(true);

    const d3 = buildZoomToRegionDirective({ page: 2, scale: 1.75 }, 'turn-1');
    expect(d3.ok).toBe(true);
    if (d3.ok) expect(ReaderDirectiveSchema.safeParse(d3.directive).success).toBe(true);

    const d4 = buildShowWidgetCardDirective(
      {
        card_type: 'term_definition',
        term: 'Ousia',
        summary: 'Essence or substance.',
      },
      'turn-1',
    );
    expect(d4.ok).toBe(true);
    if (d4.ok) expect(ReaderDirectiveSchema.safeParse(d4.directive).success).toBe(true);

    const d5 = buildSuggestNextInquiriesDirective(
      {
        inquiries: [
          { label: 'Compare Aquinas', prompt: 'Compare this with Aquinas' },
          { label: 'Define theosis', prompt: 'Define theosis in this context' },
        ],
      },
      'turn-1',
    );
    expect(d5.ok).toBe(true);
    if (d5.ok) expect(ReaderDirectiveSchema.safeParse(d5.directive).success).toBe(true);
  });
});

describe('aletheia-reader: SSRF guard & Readability extraction', () => {
  it('blocks private/reserved IPs, localhost, metadata, tailscale, and non-http protocols', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.20.30.40')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIp('100.88.12.3')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);

    const blockedUrls = [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'http://localhost:3081/health',
      'http://127.0.0.1/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'http://aletheia-server.ts.net/',
      'https://user:pass@example.com/article',
    ];
    for (const u of blockedUrls) {
      const res = await validateReaderUrl(u, { skipDnsLookup: true });
      expect(res.ok, `Expected ${u} to be blocked`).toBe(false);
    }

    // DNS rebinding / private DNS resolution check
    const privateDns = await validateReaderUrl('https://rebind.example.com/test', {
      dnsLookup: async () => [{ address: '127.0.0.1' }],
    });
    expect(privateDns.ok).toBe(false);

    const publicDns = await validateReaderUrl('https://plato.stanford.edu/entries/aristotle/', {
      dnsLookup: async () => [{ address: '171.67.193.20' }],
    });
    expect(publicDns.ok).toBe(true);
  });

  it('extracts clean Readability HTML & plain text and strips XSS scripts', async () => {
    const sampleHtml = `<!doctype html>
      <html>
        <head><title>On Participation in Plato</title></head>
        <body>
          <nav><a href="/home">Nav</a></nav>
          <article>
            <h1>On Participation in Plato</h1>
            <p class="byline">By Dr. Jane Doe</p>
            <p>In the Parmenides, Plato examines the puzzles of methexis (participation) between sensible particulars and intelligible Forms.</p>
            <p>Later Neoplatonic and patristic thinkers reworked participation to avoid treating the transcendent source as a mere spatial whole.</p>
            <script>window.__xss = true;</script>
            <img src="/diagram.png" onerror="alert(1)" alt="Diagram" />
          </article>
        </body>
      </html>`;

    const extracted = extractReadableArticle(sampleHtml, 'https://example.org/papers/plato');
    expect(extracted.title).toContain('Participation');
    expect(extracted.textContent).toContain('methexis');
    expect(extracted.contentHtml).not.toContain('<script');
    expect(extracted.contentHtml).not.toContain('onerror');
    expect(extracted.length).toBeGreaterThan(100);

    // Test fetchReadableArticle with mocked fetch & public DNS
    const mockFetch = vi.fn(async () =>
      new Response(sampleHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    ) as unknown as typeof fetch;

    const fetched = await fetchReadableArticle('https://example.org/papers/plato', {
      fetchImpl: mockFetch,
      dnsLookup: async () => [{ address: '93.184.216.34' }],
    });
    expect(fetched.title).toContain('Participation');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('aletheia-reader: vault path-jail & local document store', () => {
  let tmpRoot = '';
  let vaultDir = '';
  let outsideFile = '';
  let docsDir = '';

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'aletheia-reader-test-'));
    vaultDir = path.join(tmpRoot, 'vault');
    docsDir = path.join(tmpRoot, 'reader-docs');
    await fsp.mkdir(path.join(vaultDir, 'Theology'), { recursive: true });
    await fsp.writeFile(
      path.join(vaultDir, 'Theology', 'Palamas.md'),
      '# Gregory Palamas\n\n## Essence and Energies\n\nUncreated light is truly participated.\n',
      'utf-8',
    );
    outsideFile = path.join(tmpRoot, 'secret.md');
    await fsp.writeFile(outsideFile, '# Secret Outside Vault\n', 'utf-8');
    try {
      fs.symlinkSync(outsideFile, path.join(vaultDir, 'escape-link.md'));
    } catch {
      // ignore on platforms without symlink permission
    }
  });

  afterEach(async () => {
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('reads valid vault Markdown note read-only and blocks path/symlink escapes', async () => {
    const note = await readReaderVaultNote('Theology/Palamas.md', vaultDir);
    expect(note.readOnly).toBe(true);
    expect(note.title).toBe('Gregory Palamas');
    expect(note.path).toBe('Theology/Palamas.md');
    expect(note.headings.length).toBe(2);

    await expect(resolveReaderVaultPath('../secret.md', vaultDir)).rejects.toThrow(/traversal/i);
    await expect(resolveReaderVaultPath('/etc/passwd', vaultDir)).rejects.toThrow(/absolute/i);
    await expect(resolveReaderVaultPath('Theology/\0bad.md', vaultDir)).rejects.toThrow(/null/i);
    if (fs.existsSync(path.join(vaultDir, 'escape-link.md'))) {
      await expect(resolveReaderVaultPath('escape-link.md', vaultDir)).rejects.toThrow(/symlink|escape/i);
    }
  });

  it('saves, lists, and retrieves uploaded PDF/Markdown documents', async () => {
    const pdfMeta = await saveReaderDocument({
      originalName: 'Triads_Paper.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%mock pdf\n'),
      docsDir,
    });
    expect(pdfMeta.kind).toBe('pdf');
    expect(pdfMeta.url).toContain(pdfMeta.id);

    const list = await listReaderDocuments(docsDir);
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(pdfMeta.id);

    const fetched = await getReaderDocument(pdfMeta.id, docsDir);
    expect(fetched?.filePath).toContain(pdfMeta.storedFileName);

    await expect(
      saveReaderDocument({
        originalName: 'malware.exe',
        buffer: Buffer.from('MZ'),
        docsDir,
      }),
    ).rejects.toThrow(/unsupported/i);
  });
});

describe('aletheia-reader: structured tool execution & WS directive broadcast', () => {
  it('executes all 5 reader tools and emits validated directives via ctx.emitReaderDirective', async () => {
    const emitted: ReaderDirective[] = [];
    const ctx: ToolExecutionContext = {
      sessionKey: 'agent:main:main',
      runId: 'run-reader-test',
      emitReaderDirective: (d) => emitted.push(d),
      dispatchWorker: async () => ({
        taskId: 't-1',
        childSessionKey: 'agent:worker:1',
        runId: 'r-1',
        model: 'test',
      }),
    };

    const r1 = await executeTheiaTool(
      'open_source',
      JSON.stringify({ source_type: 'web_article', url: 'https://example.org/test', title: 'Test' }),
      ctx,
    );
    expect(r1.ok).toBe(true);

    const r2 = await executeTheiaTool(
      'highlight_passage',
      JSON.stringify({ quote: 'Uncreated energies', page: 3, label: 'Triads I.3' }),
      ctx,
    );
    expect(r2.ok).toBe(true);

    const r3 = await executeTheiaTool(
      'zoom_to_region',
      JSON.stringify({ page: 3, scale: 1.8 }),
      ctx,
    );
    expect(r3.ok).toBe(true);

    const r4 = await executeTheiaTool(
      'show_widget_card',
      JSON.stringify({
        card_type: 'term_definition',
        term: 'Theosis',
        summary: 'Participation in divine life by grace.',
      }),
      ctx,
    );
    expect(r4.ok).toBe(true);

    const r5 = await executeTheiaTool(
      'suggest_next_inquiries',
      JSON.stringify({
        inquiries: [
          { label: 'Compare Aquinas', prompt: 'Compare with Thomas Aquinas' },
          { label: 'Open Vault Note', prompt: 'Open Palamism note in vault' },
        ],
      }),
      ctx,
    );
    expect(r5.ok).toBe(true);

    expect(emitted.map((d) => d.type)).toEqual([
      'reader.open_source',
      'reader.highlight_passage',
      'reader.zoom_to_region',
      'reader.show_widget_card',
      'reader.suggest_next_inquiries',
    ]);

    // Verify gateway broadcast helper is callable without throwing even with 0 WS clients
    expect(() => broadcastReaderDirective('agent:main:main', 'run-reader-test', emitted[0])).not.toThrow();
  });

  it('adds hard truncation sentinel and next_offset when readBoundedVaultNote slices a long note', async () => {
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-reader-trunc-'));
    try {
      fs.mkdirSync(path.join(tmpVault, 'Papers'), { recursive: true });
      fs.writeFileSync(path.join(tmpVault, 'Papers', 'long.md'), `# Long Note\n\n${'Sentence one two three. '.repeat(40)}`, 'utf8');
      const clipped = await readBoundedVaultNote({ vaultPath: 'Papers/long.md', maxChars: 250, vaultRootOverride: tmpVault }) as unknown as Record<string, unknown>;
      expect(clipped.truncated).toBe(true);
      expect(clipped.has_more).toBe(true);
      expect(typeof clipped.next_offset).toBe('number');
      expect(String(clipped.excerpt)).toContain('[TRUNCATED:');
      expect(String(clipped.truncation_warning)).toContain('offset=');
    } finally {
      fs.rmSync(tmpVault, { recursive: true, force: true });
    }
  });
});
