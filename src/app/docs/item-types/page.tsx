import type { Metadata } from "next";
import Link from "next/link";
import "@/styles/connect.css";

export const metadata: Metadata = {
  title: "Item looks in TextText",
  description: "Choose an existing presentation for a TextText document or folder.",
};

export default function ItemTypesDocsPage() {
  return (
    <div className="applecms connect-shell">
      <main className="connect-main connect-doc">
        <p className="connect-provider-kicker">Item looks</p>
        <h1 className="connect-title">Choose how a document reads</h1>
        <p className="connect-lede">
          TextText keeps content in one document model. A look changes its
          presentation without moving the document or replacing its identity.
        </p>

        <section className="connect-section">
          <h2 className="connect-section-title">Use an existing look</h2>
          <p>
            Open a document and choose Look in the editor. The library shows
            previews of the available presentations. Choose Apply look to use
            one. The document keeps its content, assets, and links. To start a
            separate document with a saved look, use New from template.
          </p>
          <p>
            A document keeps the version it was given, so later library
            changes do not silently rewrite it.
          </p>
        </section>

        <section className="connect-section">
          <h2 className="connect-section-title">Give a page children</h2>
          <p>
            Open a document and choose Add subpage. Its existing text becomes the
            folder introduction and its original link still opens it. You can
            also start with an empty folder, add documents or more folders, and
            choose Add folder introduction when you have something to write.
          </p>
          <p>
            A saved link, a note, and an article from a feed can share the same
            folder. To follow a feed there, choose Subscribe to a feed. Each new
            story appears as a document that you can open, edit, or move.
          </p>
        </section>

        <section className="connect-section">
          <h2 className="connect-section-title">Preview a folder design</h2>
          <p>
            Open a folder and use Choose folder design to preview its current
            children in a different layout. Use Keep folder design to save the
            layout, or Cancel preview to return to the saved view. Default for
            new items sets the starting look for documents created later.
          </p>
          <p>
            Export design saves the layout as a JSON file. Import design lets
            you preview that file in another folder before keeping it. Review
            the design’s labels, choices, and help text before sharing it.
          </p>
        </section>

        <section className="connect-section">
          <h2 className="connect-section-title">Keep working with your files</h2>
          <p>
            Agents can edit TextPack files directly, use the local TextText
            CLI, or connect through hosted MCP. The document remains editable
            in TextText after those changes. See the{" "}
            <Link href="/docs/ai">agent guide</Link> for the connection paths.
          </p>
        </section>
      </main>
    </div>
  );
}
