import { expect, it } from "vitest";
import { accountManagementURL } from "./account-management";
it("pins management to the native server and account without copying URL credentials or state", () => {
  expect(accountManagementURL("https://texttext.app/vault/other?item=old#old", "my-account")).toBe("https://texttext.app/account/sign-in-methods?account=my-account");
  expect(accountManagementURL("http://localhost:3000/vault/test", "owner")).toBe("http://localhost:3000/account/sign-in-methods?account=owner");
});
it("rejects local app URLs, insecure remote sites, credentials and invalid account IDs", () => {
  for (const site of ["file:///app", "javascript:alert(1)", "http://remote.test", "https://user:password@texttext.app", "bad"]) expect(accountManagementURL(site,"owner")).toBeNull();
  for (const id of ["", "../other", "x&account=other", "x".repeat(129)]) expect(accountManagementURL("https://texttext.app",id)).toBeNull();
});

it("pins account settings to the exact workspace in a vault URL", () => {
  const workspace = "b1123456-1234-1234-1234-123456789abc";
  expect(accountManagementURL(`https://texttext.app/vault/${workspace}?item=old#old`, "owner", "settings"))
    .toBe(`https://texttext.app/account/settings?account=owner&workspace=${workspace}`);
  for (const path of [`/somewhere/vault/${workspace}`, `/vault/${workspace}/other`, `/?workspace=${workspace}`, "/vault/My%20workspace"]) {
    expect(accountManagementURL(`https://texttext.app${path}`, "owner", "settings"))
      .toBe("https://texttext.app/account/settings?account=owner");
  }
});
