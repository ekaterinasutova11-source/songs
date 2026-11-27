// Private file API hosted on Selectel. Existing hash routes and access keys are unchanged.
import {serviceEndpoint} from './service-url.js?v=domain1';
export const FUNCTION_URL = serviceEndpoint(globalThis.location?.origin);

// Backups are independent restic snapshots; never fall back to an outdated library.
export const GOOGLE_RESERVE_URL = '';

// Песни, изменённые за это число дней, помечаются как «новое».
export const NEW_DAYS = 2;
// Всё, что загружено до этой даты (первый перенос из Notion), новым не считается.
export const NEW_SINCE = '2026-10-01';
