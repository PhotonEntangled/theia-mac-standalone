import { WebContentsView, type BaseWindow } from 'electron';
import http from 'node:http';
import crypto from 'node:crypto';

export interface AxRefItem {
  ref: string;
  role: string;
  name: string;
  value?: string;
  backendDOMNodeId?: number;
}

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  pausedByUser: boolean;
  agentControlling: boolean;
  bridgePort: number;
  bridgeToken: string;
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'option',
  'slider',
  'spinbutton',
]);

export class BrowserController {
  private view: WebContentsView | null = null;
  private hostWindow: BaseWindow;
  private attached = false;
  private visible = false;
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  private pausedByUser = false;
  private agentControlling = false;
  private refMap = new Map<string, AxRefItem>();
  private bridgeServer: http.Server | null = null;
  private bridgePort = 0;
  private readonly bridgeToken = crypto.randomBytes(24).toString('hex');
  private onStateChange?: (state: BrowserState) => void;

  constructor(win: BaseWindow, onStateChange?: (state: BrowserState) => void) {
    this.hostWindow = win;
    this.onStateChange = onStateChange;
    this.startBridge();
  }

  private emitState() {
    this.onStateChange?.(this.getState());
  }

  getState(): BrowserState {
    const wc = this.view?.webContents;
    return {
      url: wc && !wc.isDestroyed() ? wc.getURL() : 'about:blank',
      title: wc && !wc.isDestroyed() ? wc.getTitle() : 'Browser',
      canGoBack: wc && !wc.isDestroyed() ? wc.navigationHistory.canGoBack() : false,
      canGoForward: wc && !wc.isDestroyed() ? wc.navigationHistory.canGoForward() : false,
      loading: wc && !wc.isDestroyed() ? wc.isLoading() : false,
      pausedByUser: this.pausedByUser,
      agentControlling: this.agentControlling,
      bridgePort: this.bridgePort,
      bridgeToken: this.bridgeToken,
    };
  }

  ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) {
      return this.view;
    }
    const view = new WebContentsView({
      webPreferences: {
        partition: 'persist:theia-browser',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      void wc.loadURL(url);
      return { action: 'deny' };
    });
    wc.on('did-navigate', () => this.emitState());
    wc.on('did-navigate-in-page', () => this.emitState());
    wc.on('did-start-loading', () => this.emitState());
    wc.on('did-stop-loading', () => this.emitState());
    wc.on('page-title-updated', () => this.emitState());

    this.view = view;
    this.hostWindow.contentView.addChildView(view);
    this.applyBoundsAndVisibility();
    return view;
  }

  private ensureDebugger() {
    const view = this.ensureView();
    const dbg = view.webContents.debugger;
    if (!this.attached) {
      dbg.attach('1.3');
      this.attached = true;
      dbg.on('detach', () => {
        this.attached = false;
      });
    }
    return dbg;
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }) {
    this.bounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    };
    this.applyBoundsAndVisibility();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.applyBoundsAndVisibility();
  }

  setPausedByUser(paused: boolean) {
    this.pausedByUser = paused;
    if (paused) this.agentControlling = false;
    this.emitState();
  }

  private applyBoundsAndVisibility() {
    if (!this.view) return;
    if (!this.visible || this.bounds.width < 10 || this.bounds.height < 10) {
      this.view.setVisible(false);
      this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    } else {
      this.view.setVisible(true);
      this.view.setBounds(this.bounds);
    }
  }

  async navigate(url: string) {
    const trimmed = url.trim();
    if (!trimmed) return this.getState();
    const target = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const view = this.ensureView();
    await view.webContents.loadURL(target);
    this.emitState();
    return this.getState();
  }

  goBack() {
    if (this.view?.webContents.navigationHistory.canGoBack()) {
      this.view.webContents.navigationHistory.goBack();
    }
    return this.getState();
  }

  goForward() {
    if (this.view?.webContents.navigationHistory.canGoForward()) {
      this.view.webContents.navigationHistory.goForward();
    }
    return this.getState();
  }

  reload() {
    this.view?.webContents.reload();
    return this.getState();
  }

  async snapshot(): Promise<{ url: string; title: string; refs: AxRefItem[] }> {
    const view = this.ensureView();
    const dbg = this.ensureDebugger();
    await dbg.sendCommand('Accessibility.enable');
    const res = (await dbg.sendCommand('Accessibility.getFullAXTree', { depth: 8 })) as {
      nodes?: Array<{
        ignored?: boolean;
        role?: { value?: string };
        name?: { value?: string };
        value?: { value?: string };
        backendDOMNodeId?: number;
      }>;
    };
    this.refMap.clear();
    const refs: AxRefItem[] = [];
    let counter = 1;
    for (const node of res.nodes || []) {
      if (node.ignored) continue;
      const role = String(node.role?.value || '').toLowerCase();
      const name = String(node.name?.value || '').trim();
      if (!INTERACTIVE_ROLES.has(role) && !name) continue;
      if (!INTERACTIVE_ROLES.has(role)) continue;
      if (!node.backendDOMNodeId) continue;
      const ref = `@e${counter++}`;
      const item: AxRefItem = {
        ref,
        role,
        name: name.slice(0, 120),
        ...(node.value?.value !== undefined ? { value: String(node.value.value).slice(0, 80) } : {}),
        backendDOMNodeId: node.backendDOMNodeId,
      };
      this.refMap.set(ref, item);
      refs.push(item);
      if (refs.length >= 80) break;
    }
    return {
      url: view.webContents.getURL(),
      title: view.webContents.getTitle(),
      refs,
    };
  }

  async act(params: {
    ref?: string;
    action: 'click' | 'fill' | 'type' | 'press';
    text?: string;
    key?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (this.pausedByUser) {
      return { ok: false, error: 'Browser paused by user (Take Over active).' };
    }
    this.agentControlling = true;
    this.emitState();
    try {
      const dbg = this.ensureDebugger();
      if (params.action === 'press' && params.key) {
        await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: params.key });
        await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: params.key });
        return { ok: true };
      }

      const item = params.ref ? this.refMap.get(params.ref) : undefined;
      if (!item?.backendDOMNodeId) {
        return { ok: false, error: `Unknown ref ${params.ref || ''}. Run snapshot first.` };
      }

      await dbg.sendCommand('DOM.enable');
      await dbg.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId: item.backendDOMNodeId }).catch(() => {});
      const box = (await dbg.sendCommand('DOM.getBoxModel', { backendNodeId: item.backendDOMNodeId })) as {
        model?: { content?: number[] };
      };
      const quad = box.model?.content;
      if (!quad || quad.length < 6) {
        return { ok: false, error: `Element ${params.ref} has no visible box.` };
      }
      const cx = (quad[0] + quad[4]) / 2;
      const cy = (quad[1] + quad[5]) / 2;

      // Subtle cyan highlight ring on target coordinates
      await dbg
        .sendCommand('Runtime.evaluate', {
          expression: `(() => {
            const el = document.elementFromPoint(${cx}, ${cy});
            if (el) {
              const prev = el.style.outline;
              el.style.outline = '2px solid #38bdf8';
              setTimeout(() => { el.style.outline = prev; }, 650);
            }
          })()`,
        })
        .catch(() => {});

      await dbg.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: cx,
        y: cy,
        button: 'left',
        clickCount: 1,
      });
      await dbg.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: cx,
        y: cy,
        button: 'left',
        clickCount: 1,
      });

      if ((params.action === 'fill' || params.action === 'type') && typeof params.text === 'string') {
        if (params.action === 'fill') {
          await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', modifiers: 2 });
          await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', modifiers: 2 });
        }
        await dbg.sendCommand('Input.insertText', { text: params.text });
      }
      return { ok: true };
    } finally {
      this.agentControlling = false;
      this.emitState();
    }
  }

  async screenshot(): Promise<{ dataUrl: string }> {
    const dbg = this.ensureDebugger();
    const res = (await dbg.sendCommand('Page.captureScreenshot', { format: 'png' })) as { data: string };
    return { dataUrl: `data:image/png;base64,${res.data}` };
  }

  private startBridge() {
    this.bridgeServer = http.createServer(async (req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${this.bridgeToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        body = {};
      }
      try {
        if (req.url === '/snapshot') {
          const out = await this.snapshot();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ...out }));
          return;
        }
        if (req.url === '/navigate') {
          const out = await this.navigate(String(body.url || ''));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, state: out }));
          return;
        }
        if (req.url === '/act') {
          const out = await this.act({
            ref: typeof body.ref === 'string' ? body.ref : undefined,
            action: (body.action as 'click' | 'fill' | 'type' | 'press') || 'click',
            text: typeof body.text === 'string' ? body.text : undefined,
            key: typeof body.key === 'string' ? body.key : undefined,
          });
          res.writeHead(out.ok ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(out));
          return;
        }
        if (req.url === '/screenshot') {
          const out = await this.screenshot();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ...out }));
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      }
    });
    this.bridgeServer.listen(0, '127.0.0.1', () => {
      const addr = this.bridgeServer?.address();
      if (addr && typeof addr === 'object') {
        this.bridgePort = addr.port;
        this.emitState();
      }
    });
  }

  destroy() {
    this.bridgeServer?.close();
    this.bridgeServer = null;
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.view);
      this.view.webContents.close();
    }
    this.view = null;
  }
}
