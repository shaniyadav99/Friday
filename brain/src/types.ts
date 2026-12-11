import type { FridayBrain } from './brain';

export interface Env {
  BRAIN: DurableObjectNamespace<FridayBrain>;
  // secrets
  FRIDAY_TOKEN: string;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  TAVILY_API_KEY?: string;
  NTFY_TOPIC?: string;
  // vars
  USER_NAME: string;
  TIMEZONE: string;
  MODEL_GROQ_FAST: string;
  MODEL_GROQ_SMART: string;
  MODEL_GEMINI: string;
  MODEL_OPENROUTER: string;
}

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  extra_content?: { google?: { thought_signature?: string } };
}

export interface ChatMessage {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolSchema {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** Anything the phone observes: notification, call, app_open, screen_on, screen_off, location, ... */
export interface PhoneEvent {
  type: string;
  ts: number;
  data?: Record<string, unknown>;
}

/**
 * Wearable / Health Connect sample.
 * metrics: heart_rate, resting_heart_rate, hrv, spo2, steps, sleep_session (value = minutes, ts = wake-up time),
 * body_temperature, stress, weight, calories
 */
export interface HealthSample {
  metric: string;
  ts: number;
  value: number;
  unit?: string;
  source?: string;
}

export type AgentName = 'companion' | 'coach' | 'teacher' | 'researcher' | 'health';

export interface DeviceAction {
  type: 'call' | 'open_app' | 'send_whatsapp' | 'go_quiet';
  contact?: string;
  app?: string;
  message?: string;
  mode?: 'phone' | 'whatsapp_voice' | 'whatsapp_video';
  minutes?: number;
}

export interface ChatResult {
  reply: string;
  agent: AgentName;
  toolsUsed: string[];
  /** Id of the assistant message — send it with POST /feedback. */
  messageId?: number;
  actions?: DeviceAction[];
}

export interface OutboxItem {
  id: number;
  ts: number;
  title: string;
  body: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  agent: string;
}
