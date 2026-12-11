// Executes Brain-requested device actions after explicit user confirmation on the phone,
// then reports the outcome back to the Brain /events endpoint.

import type { SQLiteDatabase } from 'expo-sqlite';
import { runTool } from '../ai/tools';
import { postEvents, type BrainDeviceAction } from './brain';

export async function executeBrainAction(
  db: SQLiteDatabase,
  action: BrainDeviceAction,
): Promise<{ ok: boolean; summary: string; result: Record<string, unknown> }> {
  let toolName: string;
  let args: Record<string, unknown>;

  switch (action.type) {
    case 'call':
      toolName = 'dial_contact';
      args = { query: action.contact ?? '', mode: action.mode ?? 'phone' };
      break;
    case 'open_app':
      toolName = 'open_app';
      args = { app_name: action.app ?? '' };
      break;
    case 'send_whatsapp':
      toolName = 'send_whatsapp_message';
      args = { contact: action.contact ?? '', message: action.message ?? '' };
      break;
    case 'go_quiet':
      toolName = 'go_quiet';
      args = { minutes: action.minutes ?? 10 };
      break;
    default:
      return { ok: false, summary: 'Unknown action type.', result: { error: 'unknown_action' } };
  }

  // The user tapped Confirm on the card — this is the only place outward actions really execute.
  const result = await runTool(toolName, args, { db, confirmed: true });
  const ok = Boolean(
    result.called || result.opened || result.ok || result.muted || (!result.error && Object.keys(result).length > 0),
  );
  const summary =
    typeof result.error === 'string'
      ? result.error
      : action.type === 'call'
        ? `Calling ${String(result.name || action.contact || 'contact')}…`
        : action.type === 'open_app'
          ? `Opened ${String(result.app || action.app || 'app')}.`
          : action.type === 'send_whatsapp'
            ? `Prepared WhatsApp message for ${String(result.name || action.contact || 'contact')}.`
            : `Muted for ${String(result.minutes || action.minutes || 10)} minutes.`;

  await postEvents(db, [
    {
      type: 'device_action',
      ts: Date.now(),
      data: { action: action.type, ok, contact: action.contact, app: action.app, error: result.error },
    },
  ]).catch(() => {});

  return { ok, summary, result };
}
