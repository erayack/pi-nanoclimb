import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { register } from './climb.ts';

export default function nanoclimb(pi: ExtensionAPI) {
  register(pi, getAgentDir());
}
