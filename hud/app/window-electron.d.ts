export interface JarvisUser {
  id: string;
  email: string;
  name?: string | null;
}

export interface JarvisAgentShare {
  allowed?: boolean;
  limited?: boolean;
  percent?: number | null;
  [key: string]: any;
}

export interface JarvisCreditStatus {
  entitled: boolean;
  plan?: string | null;
  usage?: {
    mode?: 'plan' | 'trial' | 'staff' | string;
    limited?: boolean;
    percent?: number | null;
    daily_percent?: number | null;
    voice_minutes?: any;
    [key: string]: any;
  } | null;
  agents?: Record<string, JarvisAgentShare>;
  voice_minutes?: any;
  ai_request?: any;
  [key: string]: any;
}

export interface JarvisAuthState {
  configured: boolean;
  signedIn: boolean;
  localOwnerMode?: boolean;
  awaitingBrowser?: boolean;
  user: JarvisUser | null;
  pending: boolean;
  error: string | null;
  credits?: JarvisCreditStatus | null;
}

export interface JarvisCloudResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
}

export interface JarvisResult<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface JarvisVoiceConnectRequest {
  sdp?: string;
  voice?: string;
  instructions?: string;
  [key: string]: any;
}

export interface JarvisVoiceLocalRequest {
  voice?: string;
  persona?: string;
  [key: string]: any;
}

export interface JarvisVoiceUsage {
  inputTokens?: number;
  outputTokens?: number;
  [key: string]: any;
}

export interface JarvisWifiNetwork {
  ssid: string;
  rssi?: number;
  signal?: number;
  security?: string;
  [key: string]: any;
}

export interface JarvisWifiInfo {
  ssid?: string | null;
  connected?: boolean;
  ip?: string | null;
  networks?: JarvisWifiNetwork[];
  [key: string]: any;
}

export interface JarvisSpeaker {
  id: string;
  name: string;
  host?: string;
  ip?: string;
  online: boolean;
  muted?: boolean;
  volume?: number;
  [key: string]: any;
}

export interface JarvisServerAccount {
  id?: string;
  email?: string | null;
  token?: string | null;
  [key: string]: any;
}

export interface JarvisPaywallNotice {
  reason?: string;
  upgradeUrl?: string | null;
  message?: string | null;
  resetsAt?: string | null;
}

export interface JarvisElectronBridge {
  auth?: {
    getState: () => Promise<JarvisAuthState>;
    onChanged: (cb: (state: JarvisAuthState) => void) => () => void;
    onAccessRefresh?: (cb: () => void) => () => void;
    onPaywall?: (cb: (notice: JarvisPaywallNotice) => void) => () => void;
    credits: () => Promise<JarvisCloudResult<JarvisCreditStatus>>;
    startLogin: () => Promise<void>;
    openSignup: () => Promise<void>;
    openAccount: () => Promise<void>;
    openUpgrade?: (url: string) => Promise<void>;
    [key: string]: any;
  };
  cloud?: {
    status?: () => Promise<JarvisCloudResult>;
    voiceConnect?: (req: JarvisVoiceConnectRequest) => Promise<JarvisCloudResult>;
    voiceLocal?: (req: JarvisVoiceLocalRequest) => Promise<JarvisCloudResult>;
    voiceHeartbeat?: (minutes: number, conversationId?: string, usage?: JarvisVoiceUsage) => Promise<JarvisCloudResult>;
    [key: string]: any;
  };
  voice?: {
    onStatus?: (cb: (status: any) => void) => () => void;
    onError?: (cb: (error: any) => void) => () => void;
    onTrace?: (cb: (lines: string[]) => void) => () => void;
    logs?: () => Promise<Array<{ at: number; text: string; level?: any }>>;
    onLog?: (cb: (line: { at: number; text: string; level?: any }) => void) => () => void;
    [key: string]: any;
  };
  updates?: {
    check: () => Promise<{ available?: boolean; latest?: string; [key: string]: any }>;
    onStatus?: (cb: (status: any) => void) => () => void;
    [key: string]: any;
  };
  localVoice?: {
    logs?: () => Promise<Array<{ at: number; level: 'info' | 'warn' | 'error'; text: string }>>;
    onLog?: (cb: (line: { at: number; level: 'info' | 'warn' | 'error'; text: string }) => void) => () => void;
    [key: string]: any;
  };
  speakers?: {
    wifi: () => Promise<JarvisWifiInfo>;
    [key: string]: any;
  };
  onHeyJarvisStatus?: (cb: (status: any) => void) => () => void;
  onHeyJarvisError?: (cb: (error: any) => void) => () => void;
  onTouchInputStatus?: (cb: (status: any) => void) => () => void;
  getTouchInputStatus?: () => Promise<any>;
  socialGetUrl?: (id: string) => Promise<{ success?: boolean; url?: string; [key: string]: any }>;
  onDesktopPanelMuted?: (cb: (muted: boolean) => void) => () => void;
  overlay?: {
    onMuteChanged?: (cb: (muted: boolean) => void) => () => void;
    [key: string]: any;
  };
  wifi?: {
    getInfo?: () => Promise<JarvisWifiInfo>;
    scan?: () => Promise<JarvisWifiNetwork[]>;
    [key: string]: any;
  };
  social?: {
    [key: string]: any;
  };
  browser?: {
    getState: () => Promise<{
      url: string;
      title: string;
      canGoBack: boolean;
      canGoForward: boolean;
      loading: boolean;
      pausedByUser: boolean;
      agentControlling: boolean;
      bridgePort: number;
      bridgeToken: string;
    } | null>;
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<boolean>;
    setVisible: (visible: boolean) => Promise<boolean>;
    setPaused: (paused: boolean) => Promise<any>;
    navigate: (url: string) => Promise<any>;
    back: () => Promise<any>;
    forward: () => Promise<any>;
    reload: () => Promise<any>;
    snapshot: () => Promise<{ url: string; title: string; refs: Array<{ ref: string; role: string; name: string; value?: string }> }>;
    act: (params: { ref?: string; action: 'click' | 'fill' | 'type' | 'press'; text?: string; key?: string }) => Promise<{ ok: boolean; error?: string }>;
    screenshot: () => Promise<{ dataUrl: string }>;
    onState: (cb: (state: any) => void) => () => void;
  };
  [key: string]: any;
}

declare global {
  interface Window {
    electron?: JarvisElectronBridge;
  }
}

export {};
