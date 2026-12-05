import { NativeModule, requireOptionalNativeModule } from 'expo';

import type { CapturedMessage, FridayNotificationsModuleEvents } from './FridayNotifications.types';

declare class FridayNotificationsModule extends NativeModule<FridayNotificationsModuleEvents> {
  isPermissionGranted(): boolean;
  isListenerConnected(): boolean;
  openPermissionSettings(): void;
  getAllowedApps(): string[];
  setAllowedApps(apps: string[]): void;
  getAnnounce(): boolean;
  setAnnounce(on: boolean): void;
  drainPending(): Promise<CapturedMessage[]>;
  reply(key: string, text: string): Promise<boolean>;
}

/**
 * null when the native code isn't in the build (Expo Go, iOS, web).
 * Phase 2 features need a development build: `npx expo run:android`.
 */
export default requireOptionalNativeModule<FridayNotificationsModule>('FridayNotifications');
