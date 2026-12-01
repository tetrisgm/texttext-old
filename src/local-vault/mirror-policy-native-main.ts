import { createMirrorPolicyHost } from "./mirror-policy-host";
declare const TEXTTEXT_MIRROR_POLICY_DIGEST: string;
const realm = globalThis as typeof globalThis & { texttextMirrorPolicyInstance: string };
const host = createMirrorPolicyHost(TEXTTEXT_MIRROR_POLICY_DIGEST, realm.texttextMirrorPolicyInstance);
Object.defineProperty(globalThis, "texttextMirrorPolicy", { value: host, writable: false, configurable: false });
