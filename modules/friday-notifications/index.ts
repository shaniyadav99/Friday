// Re-export the native module. On web, it will be resolved to FridayNotificationsModule.web.ts
// and on native platforms to FridayNotificationsModule.ts
export { default } from './src/FridayNotificationsModule';
export * from './src/FridayNotifications.types';
