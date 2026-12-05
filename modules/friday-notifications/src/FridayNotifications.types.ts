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

export type FridayNotificationsModuleEvents = {
  onMessages: (params: { count: number }) => void;
};
