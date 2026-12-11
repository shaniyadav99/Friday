import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  ActivityUploadEvent,
  CapturedCall,
  CapturedMessage,
  CapturedPhoneEvent,
  ContactEntry,
  FridayNotificationsModuleEvents,
  HealthConnectSample,
  HealthConnectStatus,
  InstalledApp,
  PermissionStatuses,
  VoiceEnrollResult,
  VoiceProfileInfo,
} from './FridayNotifications.types';

declare class FridayNotificationsModule extends NativeModule<FridayNotificationsModuleEvents> {
  isPermissionGranted(): boolean;
  isListenerConnected(): boolean;
  getPermissionStatuses(): PermissionStatuses;
  openPermissionSettings(): void;
  openOverlaySettings(): void;
  openAccessibilitySettings(): void;
  openUsageAccessSettings(): void;
  drainActivityEvents(): Promise<ActivityUploadEvent[]>;
  getNewAppOpenEvents(): Promise<ActivityUploadEvent[]>;
  postBrainNotification(id: number, title: string, body: string, urgent: boolean): void;
  scheduleBrainSync(): boolean;
  cancelBrainSync(): boolean;
  getHealthConnectStatus(): Promise<HealthConnectStatus>;
  requestHealthConnectPermissions(): Promise<HealthConnectStatus>;
  openHealthConnectSettings(): void;
  syncHealthConnectChanges(): Promise<HealthConnectSample[]>;
  openApp(query: string): { opened: boolean; app?: string; error?: string };
  sendWhatsAppMessage(
    phoneOrName: string,
    message: string,
  ): Promise<{
    ok: boolean;
    name?: string;
    phone?: string;
    message?: string;
    autoSent?: boolean;
    accessibilityEnabled?: boolean;
    error?: string;
  }>;
  typeScreenText(text: string): boolean;
  muteWakeMinutes(minutes: number): void;
  readCurrentScreen(): { ok: boolean; package?: string; lines?: string[]; error?: string };
  clickScreenText(query: string): boolean;
  performScreenAction(action: 'back' | 'home' | 'recents' | 'notifications'): boolean;
  showIsland(mode: 'listening' | 'thinking' | 'speaking' | 'alert', message: string, autoHideMs: number): void;
  hideIsland(): void;
  getAllowedApps(): string[];
  setAllowedApps(apps: string[]): void;
  getAnnounce(): boolean;
  setAnnounce(on: boolean): void;
  getAnnounceMode(): 'full' | 'sender';
  setAnnounceMode(mode: 'full' | 'sender'): void;
  getAnnounceCalls(): boolean;
  setAnnounceCalls(on: boolean): void;
  getAnnounceEvents(): boolean;
  setAnnounceEvents(on: boolean): void;
  getReadPhoneEvents(): boolean;
  setReadPhoneEvents(on: boolean): void;
  getExcludePayments(): boolean;
  setExcludePayments(on: boolean): void;
  getExcludedApps(): string[];
  setExcludedApps(apps: string[]): void;
  getBossName(): string;
  setBossName(name: string): void;
  getWakeEnabled(): boolean;
  setWakeEnabled(on: boolean): void;
  startBackgroundService(): boolean;
  stopBackgroundService(): boolean;
  isBackgroundServiceRunning(): boolean;
  isIgnoringBatteryOptimizations(): boolean;
  openBatteryOptimizationSettings(): void;
  getVoiceProfile(): VoiceProfileInfo | null;
  enrollVoiceSample(durationMs: number): Promise<VoiceEnrollResult>;
  getInstalledApps(): Promise<InstalledApp[]>;
  speakText(text: string): void;
  stopSpeaking(): void;
  syncPeopleHints(peopleJson: string): void;
  drainPending(): Promise<CapturedMessage[]>;
  drainCalls(): Promise<CapturedCall[]>;
  drainEvents(): Promise<CapturedPhoneEvent[]>;
  getRecentCallLog(limit: number): Promise<CapturedCall[]>;
  searchContacts(query: string): Promise<ContactEntry[]>;
  getContactHints(limit: number): Promise<string[]>;
  dialNumber(phone: string): boolean;
  placeWhatsAppCall(
    phoneOrName: string,
    video?: boolean,
  ): Promise<{
    called: boolean;
    mode?: string;
    name?: string;
    phone?: string;
    directCall?: boolean;
    error?: string;
  }>;
  scheduleReminder(id: number, title: string, body: string, triggerAtMs: number): boolean;
  cancelReminder(id: number): void;
  startListening(): boolean;
  stopListening(): void;
  reply(key: string, text: string): Promise<boolean>;
}

/**
 * null when the native code isn't in the build (Expo Go, iOS, web).
 * Requires the native development build: `npx expo run:android`.
 */
export default requireOptionalNativeModule<FridayNotificationsModule>('FridayNotifications');
