import { collectLegacyRecovery, legacyRecoveryText, withCapturedDrafts, type NativeCaptureRecovery, type LegacyRecoveryBundle } from "./legacy-recovery";

const status = document.querySelector<HTMLElement>("#status")!;
const records = document.querySelector<HTMLElement>("#records")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const download = document.querySelector<HTMLButtonElement>("#download")!;
function save(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
async function read() {
  refresh.disabled = true; download.disabled = true; download.onclick = null; records.replaceChildren();
  status.textContent = "Reading saved drafts…";
  try {
    const captures = (window as unknown as { texttextCaptureRecovery?: NativeCaptureRecovery }).texttextCaptureRecovery;
    let browserDrafts: LegacyRecoveryBundle;
    try { browserDrafts = await collectLegacyRecovery(localStorage, indexedDB); }
    catch (error) {
      // An unreadable browser journal must not hide separately preserved native
      // captures. The partial export explicitly records the omitted source.
      if (!captures?.records.length) throw error;
      browserDrafts = { version: 1, createdAt: new Date().toISOString(), records: [],
        warnings: [error instanceof Error ? error.message : "Older browser drafts could not be read. Their originals remain saved."] };
    }
    const bundle = withCapturedDrafts(browserDrafts, captures);
    status.textContent = bundle.records.length ? `${bundle.records.length} saved records. Recovery copies can contain private writing.` : "No older drafts were found in this profile.";
    if (bundle.warnings?.length) status.textContent += " " + [...new Set(bundle.warnings)].join(" ");
    download.disabled = bundle.records.length === 0;
    download.onclick = () => save("TextText older drafts.json", JSON.stringify(bundle, null, 2), "application/json");
    bundle.records.forEach((record, index) => {
      const section = document.createElement("section"), title = document.createElement("h2"), detail = document.createElement("p");
      const text = legacyRecoveryText(record);
      title.textContent = text?.title || `Saved record ${index + 1}`;
      detail.textContent = record.storage === "captureOutbox"
        ? `Saved capture · ${record.store === "pending" ? "Pending" : "Not filed"} · ${record.database ?? "Older app state"}`
        : `Recovery record ${index + 1}`;
      detail.className = "detail"; section.append(title, detail);
      if (text) {
        const preview = document.createElement("pre"); preview.textContent = text.body; section.append(preview);
        const button = document.createElement("button"); button.textContent = "Save text";
        button.onclick = () => save(`TextText recovered note ${index + 1}.md`, `${text.title}\n\n${text.body}`, "text/markdown"); section.append(button);
      } else {
        const message = document.createElement("p"); message.textContent = "A text preview is unavailable. The recovery download includes the original record."; section.append(message);
      }
      records.append(section);
    });
  } catch (error) { status.textContent = error instanceof Error ? error.message : "Saved drafts could not be read. The originals remain in this profile."; }
  finally { refresh.disabled = false; }
}
refresh.onclick = () => void read();
void read();
