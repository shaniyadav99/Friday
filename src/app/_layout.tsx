import { NativeTabs } from 'expo-router/native-tabs';
import { SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { DB_NAME, migrate } from '../lib/db';
import { AppProvider } from '../lib/AppContext';

export default function RootLayout() {
  return (
    <SQLiteProvider databaseName={DB_NAME} onInit={migrate}>
      <AppProvider>
        <StatusBar style="auto" />
        <NativeTabs>
          <NativeTabs.Trigger name="index">
            <NativeTabs.Trigger.Label>Mind</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="brain.head.profile" md="psychology" />
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="chat">
            <NativeTabs.Trigger.Label>Chat</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="bubble.left.and.bubble.right.fill" md="chat" />
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="inbox">
            <NativeTabs.Trigger.Label>Inbox</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="tray.fill" md="inbox" />
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="profile">
            <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="person.fill" md="person" />
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="settings">
            <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="gear" md="settings" />
          </NativeTabs.Trigger>
        </NativeTabs>
      </AppProvider>
    </SQLiteProvider>
  );
}
