import { referralRuntime } from '../../../src/lib/referral/runtime.mjs';

export const config = { api: { bodyParser: { sizeLimit: '96kb' } } };

export default function handler(req, res) { return referralRuntime().admin(req, res); }
