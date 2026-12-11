import 'expo-router/entry';
import { registerBrainSyncTask } from './src/lib/brainSync';
import { registerFridayHeadlessTask } from './src/lib/headlessWake';

registerFridayHeadlessTask();
registerBrainSyncTask();
