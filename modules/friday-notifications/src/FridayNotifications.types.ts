export type CapturedMessage = {
  /** stable id (app|conversation|sender|timestamp|hash) used to de-duplicate */
  id: string;
  /** Android notification key — needed to send a quick reply */
  key: string;
  /** package name, e.g. com.whatsapp */
  app: string;
  /** chat name (person or group) */
  conversation: string;
  sender: string;
  text: string;
  isGroup: boolean;
  /** ms since epoch */
  timestamp: number;
  /** notification had a quick-reply action when captured */
  canReply: boolean;
};

export type CapturedCall = {
  id: string;
  number: string;
  name: string;
  callType: 'incoming' | 'missed' | 'answered' | 'outgoing' | 'rejected' | 'blocked' | 'other';
  timestamp: number;
  durationSec?: number;
};

export type CapturedPhoneEvent = {
  id: string;
  app: string;
  title: string;
  text: string;
  category: string;
  timestamp: number;
};

export type ContactEntry = {
  name: string;
  phone: string;
};

export type InstalledApp = {
  pkg: string;
  name: string;
  isPayment: boolean;
  excluded: boolean;
};

export type VoiceProfileInfo = {
  enrolled: boolean;
  pitchHz: number;
  createdAt: number;
};

export type VoiceEnrollResult = {
  ok: boolean;
  message: string;
  pitchHz: number;
};

export type PermissionStatuses = {
  notificationAccess: boolean;
  listenerConnected: boolean;
  phoneState: boolean;
  callLog: boolean;
  contacts: boolean;
  callPhone: boolean;
  recordAudio: boolean;
  postNotifications: boolean;
  overlay: boolean;
  accessibility: boolean;
  usageStats: boolean;
};

export type ActivityUploadEvent = {
  type: 'screen_on' | 'unlock' | 'app_open';
  ts: number;
  data?: Record<string, unknown>;
};

export type HealthConnectStatus = {
  sdkStatus: 'available' | 'update_required' | 'unavailable';
  granted: boolean;
  allGranted?: boolean;
  backgroundGranted: boolean;
  grantedCount: number;
  totalCount: number;
};

export type HealthConnectSample = {
  metric: string;
  ts: number;
  value: number;
  unit?: string;
  source?: string;
};

export type FridayNotificationsModuleEvents = {
  onMessages: (params: { count: number }) => void;
  onCalls: (params: { callType: string; who: string }) => void;
  onPhoneEvents: (params: { count: number }) => void;
  onSpeechAudio: (params: { base64Wav: string; voiceMatchPct: number; durationMs: number }) => void;
  onSpeechError: (params: { message: string }) => void;
  onWakeAudio: (params: { base64Wav: string; voiceMatchPct: number }) => void;
  onWakeState: (params: { phase: 'idle' | 'listening' | 'thinking' }) => void;
  onTtsDone: () => void;
};
