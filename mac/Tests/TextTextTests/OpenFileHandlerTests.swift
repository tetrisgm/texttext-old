import Foundation
import XCTest
import TextTextWorkspaceCore
import TextTextFileProviderKit
@testable import TextTextApp

final class OpenFileHandlerTests: XCTestCase {
    func testStoredItemLinkPreservesExactIdentityAndMode() throws {
        let itemId = "6ff8302b-a47e-4320-83f3-10df80c2536b"
        let link = try XCTUnwrap(AppDelegate.storedItemLink(id: itemId, mode: .edit))
        XCTAssertEqual(link.itemId, itemId)
        XCTAssertEqual(link.mode, .edit)
        XCTAssertNil(link.workspaceHandle)
        XCTAssertNil(AppDelegate.storedItemLink(id: "../unsafe"))
    }

    @MainActor
    func testCanonicalItemLinkUsesOnlyVerifiedWorkspaceAndCurrentIndexedPack() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        let moved = root.appendingPathComponent("Moved")
        try FileManager.default.createDirectory(at: moved, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let itemId = UUID().uuidString.lowercased()
        let note = try BuiltinTextPackDocument.create(title: "Shared", body: "Shared fixture")
        let pack = try TextTextTextBundlePackage.materialize(canonicalMarkdown: "---\ntextTextId: \"\(itemId)\"\n---\n\nShared fixture",
            documentJSON: note.documentJSON, templateJSON: note.templateJSON, assets: [], sourceURL: nil, in: root)
        let target = moved.appendingPathComponent("Shared.textpack")
        try FileManager.default.moveItem(at: TextTextTextBundlePackage.zipToTextPack(packageURL: pack.url, in: root), to: target)
        let link = try XCTUnwrap(TextTextItemLink(url: URL(string: "texttext-app://item/\(itemId)?workspace=shared-workspace&mode=edit")!))
        var indexedPath: String? = "Old/Shared.textpack"
        var lookups = 0
        func resolve(workspace: String?, verified: Bool = true, pending: Bool = false) -> LocalVaultWindowController.ItemLinkDestination {
            LocalVaultWindowController.itemLinkDestination(link, workspaceId: workspace, verified: verified,
                mirrorPending: pending, root: root, indexedPath: { lookups += 1; return indexedPath })
        }
        XCTAssertEqual(resolve(workspace: nil), .wait)
        XCTAssertEqual(resolve(workspace: "owner-workspace"), .unavailable)
        XCTAssertEqual(resolve(workspace: "shared-workspace", verified: false), .wait)
        XCTAssertEqual(lookups, 0)
        XCTAssertEqual(resolve(workspace: "shared-workspace", pending: true), .wait)
        indexedPath = "Moved/Shared.textpack"
        XCTAssertEqual(resolve(workspace: "shared-workspace"), .localFile(target))
        indexedPath = nil
        XCTAssertEqual(resolve(workspace: "shared-workspace"), .unavailable)
        XCTAssertEqual(LocalVaultConnectionController.indexedItemPaths(["a.textpack": "duplicate", "b.textpack": "duplicate", "Moved/Shared.textpack": itemId]), [itemId: "Moved/Shared.textpack"])
    }

    func testLegacyItemLinkPreservesExistingOpenBehavior() {
        let link = TextTextItemLink(
            url: URL(string: "texttext-app://item/item-123")!
        )

        XCTAssertEqual(link?.itemId, "item-123")
        XCTAssertNil(link?.workspaceHandle)
        XCTAssertNil(link?.mode)
    }

    func testAgentItemLinkTargetsExactWorkspaceAndEditMode() {
        let link = TextTextItemLink(
            url: URL(
                string: "texttext-app://item/item-123?workspace=shoku-space&mode=edit"
            )!
        )

        XCTAssertEqual(link?.itemId, "item-123")
        XCTAssertEqual(link?.workspaceHandle, "shoku-space")
        XCTAssertEqual(link?.mode, .edit)
    }

    func testItemLinkRejectsUnsafeOrAmbiguousTargets() {
        XCTAssertNil(TextTextItemLink(
            url: URL(string: "texttext-app://item/item%2Fother?workspace=shoku-space")!
        ))
        XCTAssertNil(TextTextItemLink(
            url: URL(string: "texttext-app://item/item-123?workspace=shoku%2Fspace")!
        ))
        XCTAssertNil(TextTextItemLink(
            url: URL(
                string: "texttext-app://item/item-123?workspace=one&workspace=two"
            )!
        ))
        XCTAssertNil(TextTextItemLink(
            url: URL(string: "texttext-app://item/item-123?mode=compose")!
        ))
    }

    func testExplicitModeOverridesTheDefaultKindBehavior() {
        let note = TextTextItemOpenTarget(
            handle: "workspace",
            itemId: "note-id",
            slug: "note",
            kind: "note"
        )
        let article = TextTextItemOpenTarget(
            handle: "workspace",
            itemId: "article-id",
            slug: "article",
            kind: "article"
        )

        XCTAssertEqual(note.appPath(mode: .read), "/t/workspace/note")
        XCTAssertEqual(
            article.appPath(mode: .edit),
            "/t/workspace/article?edit=1&id=article-id"
        )
    }

    func testPendingItemLinksKeepTheLatestModeForOneExactTarget() {
        var pending = PendingTextTextItemLinks()
        pending.enqueue(TextTextItemLink(
            url: URL(
                string: "texttext-app://item/item-123?workspace=shoku-space&mode=read"
            )!
        )!)
        pending.enqueue(TextTextItemLink(
            url: URL(
                string: "texttext-app://item/item-123?workspace=shoku-space&mode=edit"
            )!
        )!)

        let links = pending.drain()

        XCTAssertEqual(links.count, 1)
        XCTAssertEqual(links.first?.mode, .edit)
        XCTAssertEqual(pending.count, 0)
    }

    func testPendingItemLinksStayBoundedDuringColdLaunch() {
        var pending = PendingTextTextItemLinks()
        for index in 0..<12 {
            pending.enqueue(TextTextItemLink(
                url: URL(
                    string: "texttext-app://item/item-\(index)?workspace=shoku-space"
                )!
            )!)
        }

        let links = pending.drain()

        XCTAssertEqual(links.count, 8)
        XCTAssertEqual(links.first?.itemId, "item-4")
        XCTAssertEqual(links.last?.itemId, "item-11")
    }

    func testOnlyTextTextFileProviderFileIdentifiersAreManaged() {
        XCTAssertTrue(OpenFileHandler.isTextTextFileProviderItem("file:workspace:item-id"))
        XCTAssertFalse(OpenFileHandler.isTextTextFileProviderItem("folder:workspace:folder-id"))
        XCTAssertFalse(OpenFileHandler.isTextTextFileProviderItem("unrelated-provider-id"))
        XCTAssertFalse(OpenFileHandler.isTextTextFileProviderItem(nil))
    }

    func testFileProviderNoteOpensInTheRegularNoteEditor() throws {
        let itemId = "b327ab80-cadf-439e-a589-975b7a610d67"
        let file = try temporaryFile(
            named: "for codex.md",
            contents: """
            ---
            slug: "for-codex"
            title: "for codex"
            kind: "note"
            status: "draft"
            ---

            A normal TextText note.
            """
        )

        let target = OpenFileHandler.managedTarget(
            for: file,
            fallbackHandle: nil,
            fileProviderIdentifier: "file:bright-blue-journal:\(itemId)"
        )

        XCTAssertEqual(target?.handle, "bright-blue-journal")
        XCTAssertEqual(target?.itemId, itemId)
        XCTAssertEqual(target?.kind, "note")
        XCTAssertEqual(
            target?.appPath,
            "/t/bright-blue-journal/for-codex?edit=1&id=\(itemId)"
        )
    }

    func testWorkspaceIdentityOpensNoteWhenNoFileProviderIdentifierExists() throws {
        let serverText = """
        ---
        slug: local-note
        title: Local note
        kind: note
        ---

        Local body.
        """
        let text = MarkdownIdentityCodec.inject(
            into: serverText,
            itemId: "local-note-id",
            folderId: "notes-folder-id",
            kind: "note"
        )
        let file = try temporaryFile(named: "Local note.md", contents: text)

        let target = OpenFileHandler.managedTarget(
            for: file,
            fallbackHandle: "workspace-handle"
        )

        XCTAssertEqual(
            target?.appPath,
            "/t/workspace-handle/local-note?edit=1&id=local-note-id"
        )
    }

    func testManagedNoteCanFallBackToSlugWhenProviderOmitsItemId() throws {
        let file = try temporaryFile(
            named: "Provider note.md",
            contents: """
            ---
            slug: provider-note
            title: Provider note
            kind: note
            ---

            Body.
            """
        )

        let target = OpenFileHandler.managedTarget(
            for: file,
            fallbackHandle: "workspace-handle"
        )

        XCTAssertNil(target?.itemId)
        XCTAssertEqual(target?.appPath, "/t/workspace-handle/provider-note?edit=1")
    }

    func testManagedArticleOpensInItsNormalItemView() throws {
        let file = try temporaryFile(
            named: "Article.md",
            contents: """
            ---
            slug: article-slug
            title: Article
            kind: article
            ---

            Article body.
            """
        )

        let target = OpenFileHandler.managedTarget(
            for: file,
            fallbackHandle: nil,
            fileProviderIdentifier: "file:workspace-handle:article-id"
        )

        XCTAssertEqual(target?.appPath, "/t/workspace-handle/article-slug")
    }

    func testFilenameAndTitleCharactersDoNotControlManagedIdentity() throws {
        let file = try temporaryFile(
            named: "Why question question.md",
            contents: """
            ---
            slug: why-question-question
            title: "Why?? / really: yes"
            kind: note
            ---

            Body.
            """
        )

        let target = OpenFileHandler.managedTarget(
            for: file,
            fallbackHandle: nil,
            fileProviderIdentifier: "file:workspace-handle:stable-item-id"
        )

        XCTAssertEqual(target?.itemId, "stable-item-id")
        XCTAssertEqual(
            target?.appPath,
            "/t/workspace-handle/why-question-question?edit=1&id=stable-item-id"
        )
    }

    func testColdMarkdownImportWaitsForVerifiedAccountAndFolderAndCreatesOneCopy() throws {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let root = temporary.appendingPathComponent("Workspace")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let source = temporary.appendingPathComponent("Original.md")
        let bytes = Data("# Original\n\nKeep these contents.\n".utf8)
        try bytes.write(to: source)
        let origin = URL(string: "https://texttext.test")!
        let owner = LocalVaultAccountCredential(origin: origin, token: "fixture-owner", accountId: "owner")
        let other = LocalVaultAccountCredential(origin: origin, token: "fixture-other", accountId: "other")
        var pending = PendingExternalImport(item: try OpenFileHandler.externalPlainTextImport(for: source), account: nil, root: nil)

        XCTAssertNil(pending.destination(account: nil, root: nil))
        XCTAssertNil(pending.destination(account: owner, root: nil))
        XCTAssertNil(pending.destination(account: other, root: root))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [])
        let target = try XCTUnwrap(pending.destination(account: owner, root: root))
        let first = try LocalVaultWindowController.writeExternalNote(pending.item, account: owner, root: target)
        XCTAssertEqual(try LocalVaultWindowController.writeExternalNote(pending.item, account: owner, root: target), first)
        let saved = try LocalVaultDocumentStore(root: root).read(path: first.lastPathComponent)
        XCTAssertTrue(saved.contents.markdown.contains("Keep these contents."))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".textpack") }.count, 1)
        XCTAssertEqual(try Data(contentsOf: source), bytes)
    }

    func testColdBookmarkImportWaitsForVerifiedAccountAndFolderAndCreatesOneCopy() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let source = try XCTUnwrap(URL(string: "https://example.invalid/article"))
        let origin = try XCTUnwrap(URL(string: "https://texttext.test"))
        let owner = LocalVaultAccountCredential(origin: origin, token: "fixture-owner", accountId: "owner")
        let other = LocalVaultAccountCredential(origin: origin, token: "fixture-other", accountId: "other")
        var pending = PendingExternalImport(item: try XCTUnwrap(OpenFileHandler.externalBookmarkImport(for: source)), account: nil, root: nil)
        XCTAssertNil(OpenFileHandler.externalBookmarkImport(for: URL(fileURLWithPath: "/tmp/file.md")))
        XCTAssertNil(pending.destination(account: nil, root: root))
        XCTAssertNil(pending.destination(account: owner, root: nil))
        XCTAssertNil(pending.destination(account: other, root: root))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [])
        let target = try XCTUnwrap(pending.destination(account: owner, root: root))
        let first = try LocalVaultWindowController.writeExternalNote(pending.item, account: owner, root: target)
        XCTAssertEqual(try LocalVaultWindowController.writeExternalNote(pending.item, account: owner, root: target), first)
        let saved = try LocalVaultDocumentStore(root: root).read(path: first.lastPathComponent)
        XCTAssertTrue(saved.contents.markdown.contains(source.absoluteString))
        XCTAssertTrue(saved.contents.markdown.contains("kind: \"bookmark\"") || saved.contents.markdown.contains("kind: bookmark"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".textpack") }.count, 1)
    }

    func testWarmMarkdownImportRetainsItsAccountAndRootAfterFilingRefusal() throws {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let root = temporary.appendingPathComponent("Workspace")
        let otherRoot = temporary.appendingPathComponent("Another workspace")
        for directory in [root, otherRoot] {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        defer { try? FileManager.default.removeItem(at: temporary) }
        let source = temporary.appendingPathComponent("Source.md")
        let bytes = Data("Import this only into the original workspace.".utf8)
        try bytes.write(to: source)
        let origin = URL(string: "https://texttext.test")!
        let signingIn = LocalVaultAccountCredential(origin: origin, token: "fixture-owner")
        let owner = LocalVaultAccountCredential(origin: origin, token: "fixture-owner", accountId: "owner")
        let other = LocalVaultAccountCredential(origin: origin, token: "fixture-other", accountId: "other")
        var pending = PendingExternalImport(item: try OpenFileHandler.externalPlainTextImport(for: source), account: signingIn, root: root)
        let binding = try LocalVaultSyncBinding(origin: origin, workspaceId: "fixture")
        try PortableWorkspaceBinding.bindVerified(root: root, binding: binding)
        try LocalVaultAccountRootOwnership.open(root: root, binding: binding, accountId: "owner")

        XCTAssertNil(pending.destination(account: other, root: root))
        XCTAssertNil(pending.destination(account: owner, root: otherRoot))
        let target = try XCTUnwrap(pending.destination(account: owner, root: root))
        XCTAssertThrowsError(try LocalVaultWindowController.writeExternalNote(pending.item, account: other, root: target))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: otherRoot.path), [])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".textpack") }, [])
        XCTAssertEqual(try LocalVaultWindowController.writeExternalNote(pending.item, account: owner, root: target).pathExtension, "textpack")
        XCTAssertEqual(try Data(contentsOf: source), bytes)
    }

    func testPackageTypesStayOutsideTheLaunchServicesPlainTextImporter() throws {
        for name in ["Document.textpack", "Document.textbundle"] {
            let source = URL(fileURLWithPath: "/fixture/\(name)")
            XCTAssertTrue(OpenFileHandler.isSupported(source))
            XCTAssertFalse(OpenFileHandler.isPlainTextSource(source))
            XCTAssertThrowsError(try OpenFileHandler.externalPlainTextImport(for: source))
        }
    }

    func testExternalTextFileBecomesANormalNote() throws {
        let file = try temporaryFile(
            named: "Outside note.txt",
            contents: "Plain text stays intact."
        )

        let item = try OpenFileHandler.externalNoteImport(for: file)

        XCTAssertEqual(item.title, "Outside note")
        XCTAssertEqual(item.body, "Plain text stays intact.")
        XCTAssertTrue(item.markdown.contains("title: \"Outside note\""))
        XCTAssertTrue(item.markdown.contains("kind: note"))
        XCTAssertTrue(item.markdown.hasSuffix("Plain text stays intact."))
    }

    func testExternalMarkdownFrontmatterIsUsedWithoutDuplicatingIt() throws {
        let file = try temporaryFile(
            named: "filename.md",
            contents: """
            ---
            title: "Why??"
            custom: value
            ---

            Markdown body.
            """
        )

        let item = try OpenFileHandler.externalNoteImport(for: file)

        XCTAssertEqual(item.title, "Why??")
        XCTAssertEqual(item.body, "\nMarkdown body.")
        XCTAssertFalse(item.body.contains("custom: value"))
        XCTAssertTrue(item.markdown.contains("title: \"Why??\""))
    }

    func testExternalImportIsIdempotentForUnchangedFile() throws {
        let file = try temporaryFile(named: "Repeat.md", contents: "First body")
        let first = try OpenFileHandler.externalNoteImport(for: file)
        let second = try OpenFileHandler.externalNoteImport(for: file)
        try "Second body".write(to: file, atomically: true, encoding: .utf8)
        let changed = try OpenFileHandler.externalNoteImport(for: file)

        XCTAssertEqual(first.idempotencyKey, second.idempotencyKey)
        XCTAssertNotEqual(first.idempotencyKey, changed.idempotencyKey)
    }

    func testTextPackWorkspaceFileOpensAsManagedTarget() throws {
        // A double-clicked `.textpack` (zipped textbundle) must resolve to its
        // post, not garble as raw bytes: text(at:) routes it through the package
        // reader, and managedTarget then parses the text.md frontmatter.
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let markdown = """
        ---
        slug: "hello-textpack"
        title: "Hello TextPack"
        kind: "article"
        status: "draft"
        ---

        Body inside a zipped textbundle.
        """
        let bundle = try TextTextTextBundlePackage.materialize(
            canonicalMarkdown: markdown, assets: [], sourceURL: nil, in: root)
        let zipped = try TextTextTextBundlePackage.zipToTextPack(
            packageURL: bundle.url, in: root)
        let named = root.appendingPathComponent("Hello TextPack.textpack")
        try FileManager.default.moveItem(at: zipped, to: named)

        let target = OpenFileHandler.managedTarget(
            for: named,
            fallbackHandle: "demo",
            fileProviderIdentifier: "file:demo:item-99")
        XCTAssertEqual(target?.handle, "demo")
        XCTAssertEqual(target?.itemId, "item-99")
        XCTAssertEqual(target?.slug, "hello-textpack")
        XCTAssertEqual(target?.kind, "article")
    }

    private func temporaryFile(named name: String, contents: String) throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true
        )
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent(name)
        try contents.write(to: file, atomically: true, encoding: .utf8)
        return file
    }
}
