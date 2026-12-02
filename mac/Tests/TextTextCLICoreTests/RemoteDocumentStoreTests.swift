import TextTextFileProviderKit
import XCTest
import TextTextWorkspaceCore

@testable import TextTextCLICore

final class RemoteDocumentStoreTests: XCTestCase {
    func testFolderCommandDecodesWithoutPretendingToHaveDocumentBytes() throws {
        let response = #"{"structuredContent":{"item":{"id":"folder_42","kind":"folder","path":"Ideas","title":"Ideas"},"items":[]},"content":[{"type":"text","text":"folder listing"}]}"#
        let reply = try JSONDecoder().decode(TextTextAgentCommandReply.self, from: Data(response.utf8))
        XCTAssertEqual(reply.structuredContent?.item?.id, "folder_42")
        XCTAssertNil(reply.structuredContent?.item?.hash)
        XCTAssertEqual(reply.message, "folder listing")
        let invalid = response.replacingOccurrences(of: #""kind":"folder""#, with: #""kind":"note""#)
        XCTAssertThrowsError(try JSONDecoder().decode(TextTextAgentCommandReply.self, from: Data(invalid.utf8)))
    }

    func testCanonicalInventoryUsesPhysicalPathsBeyondLegacyHundredAndCanonicalFolderForCreate() async throws {
        let legacy = folder(id: "legacy", name: "Notes", path: "notes", mode: "notes")
        let api = FakeCLISyncAPI(workspace: workspace(folders: [legacy]), manifests: [:], contents: ["target": ("exact body", "hash")], commandPath: "Notes/New-created.textpack")
        var entries = (0..<150).map { LocalVaultRemoteItem(itemId: "id-\($0)", relativePath: "Notes/File-\($0).textpack", revision: "r") }
        entries.append(.init(itemId: "target", relativePath: "Notes/Receipt-target.textpack", revision: "r"))
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: ["Notes"], items: entries))
        let fresh = RemoteDocumentStore(api: api)
        let listed = try await fresh.list()
        let resolved = try await fresh.resolve("Notes/Receipt-target.textpack")
        XCTAssertEqual(listed.count, 151)
        XCTAssertEqual(resolved.itemId, "target")
        let receipt = try await fresh.create(title: "New", body: nil, folder: "Notes", kind: "note", idempotencyKey: "canonical-new")
        let reopened = try await RemoteDocumentStore(api: api).resolve(receipt.path)
        XCTAssertEqual(reopened.itemId, "created")
        XCTAssertEqual(reopened.path, receipt.path)
        let created = await api.lastCreate()
        let events = await api.recordedEvents()
        XCTAssertEqual(created?.folderPath, "Notes")
        XCTAssertFalse(events.contains("workspace"))
    }

    func testCapturedAuthorityIsRevalidatedAfterInventoryBeforeCreate() async throws {
        let api = FakeCLISyncAPI(workspace: workspace(folders: []), manifests: [:])
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: ["Notes"], items: []))
        let authority = ChangingCLIAuthority()
        let store = RemoteDocumentStore(api: api, validateAuthority: { try authority.validate() })
        do { _ = try await store.create(title: "No write", folder: "Notes"); XCTFail("changed credential must refuse") } catch {}
        let created = await api.lastCreate()
        XCTAssertNil(created)
    }

    func testCreateRefusesChangedAuthorityAfterSuccessOrLostReplyWithoutRetrying() async throws {
        for lostReply in [false, true] {
            let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
            let api = FakeCLISyncAPI(workspace: workspace(folders: [notes]), manifests: [:], commandPath: "Notes/New.textpack")
            if lostReply { await api.loseNextCreateReply() }
            let authority = ChangingCLIAuthority(failAfter: 3)
            let store = RemoteDocumentStore(api: api, validateAuthority: { try authority.validate() })
            do { _ = try await store.create(title: "New", folder: "Notes"); XCTFail("no stale response acknowledgement") } catch {}
            let events = await api.recordedEvents()
            XCTAssertEqual(events.filter { $0 == "run:create_item" }.count, 1)
        }
    }

    func testPhysicalReceiptPathWinsOverUnrelatedLegacyVirtualDisplayPath() async throws {
        let legacy = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(workspace: workspace(folders: [legacy]), manifests: [legacy.id: [item(id: "wrong", title: "Receipt-target")]])
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: ["Notes"], items: [
            .init(itemId: "target", relativePath: "Notes/Receipt-target.textpack", revision: "r"),
            .init(itemId: "wrong", relativePath: "Notes/Other.textpack", revision: "r")]))
        let resolved = try await RemoteDocumentStore(api: api).resolve("Notes/Receipt-target.textpack")
        XCTAssertEqual(resolved.itemId, "target")
        do { _ = try await RemoteDocumentStore(api: api).resolve("Foreign/Receipt-target.textpack"); XCTFail("foreign parent must not fall back to global basename") }
        catch TextTextCLIError.documentNotFound { }
    }

    func testCreateWithoutFolderFilesAtRootWithRetiredCategoryNamesPresent() async throws {
        let api = FakeCLISyncAPI(workspace: workspace(folders: []), manifests: [:], commandPath: "New.textpack")
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: ["Notes", "Bookmarks", "Blog"], items: []))
        let created = try await RemoteDocumentStore(api: api).create(title: "New")
        let sent = await api.lastCreate()
        let request = try XCTUnwrap(sent)
        let args = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.markdown.utf8)) as? [String: Any])
        XCTAssertNil(args["folder_path"])
        XCTAssertNil(args["kind"])
        XCTAssertEqual(created.path, "New.textpack")
        XCTAssertEqual(created.folderId, "")
    }

    func testRequestedFolderNormalizesNFCButSendsExactPhysicalSpelling() async throws {
        let actual = "Cafe\u{301}"
        let api = FakeCLISyncAPI(workspace: workspace(folders: []), manifests: [:], commandPath: actual + "/New.textpack")
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: [actual], items: []))
        _ = try await RemoteDocumentStore(api: api).create(title: "New", folder: "Café")
        let request = await api.lastCreate()
        XCTAssertEqual(Array(request!.folderPath.utf8), Array(actual.utf8))
    }

    func testCanonicalAliasInventoryRefusesBeforeCreateRatherThanPickingSpelling() async throws {
        let api = FakeCLISyncAPI(workspace: workspace(folders: []), manifests: [:])
        await api.setCanonicalInventory(.init(workspaceId: "workspace", accountId: "account", name: "Fixture", folders: ["Notes", "notes"], items: []))
        do { _ = try await RemoteDocumentStore(api: api).list(); XCTFail("ambiguous inventory must refuse") } catch {}
        let events = await api.recordedEvents()
        XCTAssertTrue(events.isEmpty)
    }

    func testCLIWorkspaceChoosesSignedInDeviceCredentialWithoutAMount() async throws {
        let root = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let credential = root.appendingPathComponent("credentials.json")
        try Data(
            """
            {"token":"wsk_device","serverOrigin":"https://texttext.app"}
            """.utf8
        ).write(to: credential)

        let workspace = try await CLIWorkspace.locate(environment: [
            "TEXTTEXT_VAULT_CONFIG": root.appendingPathComponent("missing-vault.json").path,
            "TEXTTEXT_CREDENTIALS_PATH": credential.path
        ])

        XCTAssertTrue(workspace.usesRemoteSync)
    }

    func testExplicitWorkspaceRootStillSelectsTheLocalBackend() async throws {
        let root = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let credential = root.appendingPathComponent("credentials.json")
        try Data(
            """
            {"token":"wsk_device","serverOrigin":"https://texttext.app"}
            """.utf8
        ).write(to: credential)

        let workspace = try await CLIWorkspace.locate(environment: [
            "TEXTTEXT_VAULT_CONFIG": root.appendingPathComponent("missing-vault.json").path,
            "TEXTTEXT_CREDENTIALS_PATH": credential.path,
            "TEXTTEXT_WORKSPACE_ROOT": root.path,
        ])

        XCTAssertFalse(workspace.usesRemoteSync)
    }

    func testMissingCredentialDoesNotSilentlyDependOnAFileProviderMount() async {
        let missing = FileManager.default.temporaryDirectory
            .appendingPathComponent("texttext-missing-\(UUID().uuidString).json")
        do {
            _ = try await CLIWorkspace.locate(environment: [
                "TEXTTEXT_VAULT_CONFIG": missing.path,
                "TEXTTEXT_CREDENTIALS_PATH": missing.path
            ])
            XCTFail("Missing credentials must refuse")
        } catch { XCTAssertEqual(error as? TextTextCLIError, .workspaceNotFound) }
    }

    func testRemoteWorkspaceRejectsAbsoluteDocumentPaths() async throws {
        let root = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let credential = root.appendingPathComponent("credentials.json")
        try Data(
            """
            {"token":"wsk_device","serverOrigin":"https://texttext.app"}
            """.utf8
        ).write(to: credential)
        let workspace = try await CLIWorkspace.locate(environment: [
            "TEXTTEXT_VAULT_CONFIG": root.appendingPathComponent("missing-vault.json").path,
            "TEXTTEXT_CREDENTIALS_PATH": credential.path
        ])

        do {
            _ = try await workspace.resolve("/tmp/outside.textpack")
            XCTFail("expected an absolute remote path to be rejected")
        } catch TextTextCLIError.invalidDocument(let reason) {
            XCTAssertTrue(reason.contains("workspace-relative"))
        }
    }

    func testListsNestedDocumentsWithoutAFileProviderMount() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let research = folder(
            id: "research", name: "Research", path: "Notes/Research",
            mode: "notes", parentId: notes.id)
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes, research]),
            manifests: [
                notes.id: [item(id: "recent", title: "Recent")],
                research.id: [
                    item(id: "same-1", title: "Same"),
                    item(id: "same-2", title: "Same"),
                ],
            ])
        let store = RemoteDocumentStore(api: api)

        let paths = try await store.list()

        XCTAssertTrue(paths.contains("Notes/Recent.textpack"))
        XCTAssertEqual(paths.filter { $0.hasPrefix("Notes/Research/Same") }.count, 2)
        let researchPaths = try await store.list(under: "Notes/Research")
        XCTAssertEqual(researchPaths.count, 2)
    }

    /// The route allows two dozen workspace commands. Until `texttext do`
    /// existed, this executable could issue about six of them, so an agent on
    /// this Mac could be told it may move an item or comment on one and have
    /// no way to say it. A verification pass caught the claim before the
    /// capability.
    func testRunCommandReachesTheRouteWithItsOwnArguments() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: []],
            contents: [:])
        let store = RemoteDocumentStore(api: api)

        let reply = try await store.runCommand(
            "move_item",
            argumentsJSON: #"{"id":"recent","folder_path":"notes"}"#)

        XCTAssertEqual(reply, "ok")
        let ran = await api.lastRanCommand()
        XCTAssertEqual(ran?.name, "move_item")
        XCTAssertEqual(ran?.argumentsJSON, #"{"id":"recent","folder_path":"notes"}"#)
        let events = await api.recordedEvents()
        XCTAssertEqual(events, ["run:move_item"])
    }

    func testRunCommandReportsAStaleRevisionWithoutAskingForSignIn() async throws {
        let api = FakeCLISyncAPI(workspace: workspace(folders: []), manifests: [:], contents: [:])
        let store = RemoteDocumentStore(api: api)
        do {
            _ = try await store.runCommand("append_to_item", argumentsJSON: "{}")
            XCTFail("A stale append must fail")
        } catch let error as TextTextCLIError {
            XCTAssertEqual(error, .commandRejected("The item changed. Read it again before editing."))
            XCTAssertEqual(error.localizedDescription, "The item changed. Read it again before editing.")
        }
    }

    func testSearchUsesSharedCommandAndResultIdReadsBackExactly() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let result = TextTextAgentSearchResult(
            id: "recent", slug: "recent", title: "Planning note", kind: "note",
            status: "draft", hash: "hash-1",
            snippet: "Evidence follows the launch owner review and revised brief.",
            folderPath: "Notes/Research", path: "Notes/Research/actual-server-name.textpack")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("# Recent\n\nA field observation", "hash-1")],
            searchResults: [result])
        let store = RemoteDocumentStore(api: api)

        let matches = try await store.search("launch brief evidence")
        XCTAssertEqual(matches.map(\.id), ["recent"])
        XCTAssertEqual(matches.map(\.folderPath), ["Notes/Research"])
        let searchQuery = await api.lastSearchQuery()
        XCTAssertEqual(searchQuery, "launch brief evidence")

        let exact = try await store.resolve(matches[0].id)
        XCTAssertEqual(exact.itemId, "recent")
        XCTAssertEqual(exact.path, "Notes/Research/actual-server-name.textpack")
        let markdown = try await store.readMarkdown(at: exact)
        XCTAssertEqual(markdown, "# Recent\n\nA field observation")
        let events = await api.recordedEvents()
        XCTAssertEqual(events, ["search", "read"])
    }

    func testDirectItemIdReadDoesNotInventoryWorkspaceManifests() async throws {
        let itemId = "00000000-0000-4000-8000-000000000123"
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: []), manifests: [:],
            contents: [itemId: ("# Exact\n\nOne item.", "hash-exact")])
        let store = RemoteDocumentStore(api: api)

        let exact = try await store.resolve(itemId)
        let content = try await store.readContent(at: exact)

        XCTAssertEqual(exact.itemId, itemId)
        XCTAssertEqual(content.markdown, "# Exact\n\nOne item.")
        XCTAssertEqual(content.hash, "hash-exact")
        let events = await api.recordedEvents()
        XCTAssertEqual(events, ["read"])
    }

    func testReadThenWriteUsesTheCommandHashAndAgentAttribution() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("# Before\n", "hash-1")])
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")

        let body = try await store.readMarkdown(at: document)
        XCTAssertEqual(body, "# Before\n")
        let actor = AgentActor(
            name: "Codex", activity: .edit,
            message: "Tighten the introduction", itemId: document.itemId)
        try await CLICommandActor.$current.withValue(actor) {
            try await store.writeMarkdown("# After\n", to: document)
        }

        let capturedRequest = await api.lastPut()
        let request = try XCTUnwrap(capturedRequest)
        XCTAssertEqual(request.postId, "recent")
        XCTAssertEqual(request.markdown, "# After\n")
        XCTAssertEqual(request.hash, "hash-1")
        XCTAssertEqual(request.agentName, "Codex")
        XCTAssertEqual(request.agentIntent, "Tighten the introduction")
        let readCount = await api.commandReadCount()
        XCTAssertEqual(readCount, 1, "the guarded write must reuse its read")
    }

    func testAppendRefreshesARejectedRevisionAndKeepsTheSameRetryKey() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("Before", "hash-1")])
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")
        _ = try await store.readMarkdown(at: document)
        await api.advanceAppendFixture(to: "Before + peer", hash: "hash-2")

        try await store.appendMarkdown("Agent", to: document, idempotencyKey: "append-once")

        let requests = await api.recordedAppendRequests()
        XCTAssertEqual(requests.map(\.hash), ["hash-1", "hash-2"])
        XCTAssertEqual(requests.map(\.key), ["append-once", "append-once"])
        XCTAssertEqual(requests.map(\.markdown), ["Agent", "Agent"])
    }

    func testConflictIsReportedAsAChangedDocument() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("Before", "hash-1")],
            updateResult: .failure(.conflict))
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")

        do {
            try await store.writeMarkdown("After", to: document)
            XCTFail("expected the stale write to be refused")
        } catch TextTextCLIError.documentChanged(let name) {
            XCTAssertEqual(name, "Notes/Recent.textpack")
        } catch {
            XCTFail("expected documentChanged, got \(error)")
        }
    }

    func testExplicitStaleHashStopsBeforeTheMutation() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("# Current\n", "hash-current")])
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")

        do {
            try await store.writeMarkdown(
                "# Stale\n", to: document, ifMatchHash: "hash-old")
            XCTFail("expected the stale prepared write to be refused")
        } catch TextTextCLIError.documentChanged(let name) {
            XCTAssertEqual(name, "Notes/Recent.textpack")
        }
        let request = await api.lastPut()
        XCTAssertNil(request)
    }

    func testVersionedReadReturnsTheGuardHash() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": ("# Current\n", "hash-current")])
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")

        let content = try await store.readContent(at: document)

        XCTAssertEqual(content.markdown, "# Current\n")
        XCTAssertEqual(content.hash, "hash-current")
    }

    func testSectionEditSendsOnlyTheTargetedBodyAndItsExpectedValue() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let markdown = "## Pricing\n\nTen dollars.\n\n## Availability\n\nToday."
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: [item(id: "recent", title: "Recent")]],
            contents: ["recent": (markdown, "hash-1")])
        let store = RemoteDocumentStore(api: api)
        let document = try await store.resolve("Recent")
        let current = try await store.readMarkdown(at: document)
        let section = try XCTUnwrap(DocumentSections.find("Pricing", in: current))

        let actor = AgentActor(
            name: "Codex", activity: .edit,
            section: "Pricing", message: "Update pricing",
            itemId: document.itemId)
        try await CLICommandActor.$current.withValue(actor) {
            try await store.replaceSectionBody(
                "Twelve dollars.", section: section, in: document)
        }

        let captured = await api.lastSectionUpdate()
        let request = try XCTUnwrap(captured)
        XCTAssertEqual(request.section, "## Pricing")
        XCTAssertEqual(request.expectedBody, "Ten dollars.")
        XCTAssertEqual(request.replacementBody, "Twelve dollars.")
        XCTAssertEqual(request.hash, "hash-1")
        XCTAssertEqual(request.agentName, "Codex")
        XCTAssertEqual(request.agentIntent, "Update pricing")
    }

    func testCreateUsesTheRequestedFolderAndOneStableIdempotencyKey() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: []])
        let store = RemoteDocumentStore(api: api)

        let actor = AgentActor(
            name: "Codex", activity: .edit,
            message: "Create field notes")
        let created = try await CLICommandActor.$current.withValue(actor) {
            try await store.create(
                title: "Field notes", body: "A useful observation.", folder: "Notes")
        }

        XCTAssertEqual(created.path, "Notes/Field notes.textpack")
        let capturedRequest = await api.lastCreate()
        let request = try XCTUnwrap(capturedRequest)
        XCTAssertEqual(request.folderPath, notes.path)
        XCTAssertTrue(request.markdown.contains("Field notes"))
        XCTAssertTrue(request.markdown.contains("A useful observation."))
        XCTAssertTrue(request.idempotencyKey.hasPrefix("cli-create-"))
        XCTAssertEqual(request.agentName, "Codex")
        XCTAssertEqual(request.agentIntent, "Create field notes")
    }

    func testGenericCreateLeavesFolderDefaultSelectionToCanonicalCommand() async throws {
        let blog = folder(id: "blog", name: "Blog", path: "blog", mode: "blog")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [blog]),
            manifests: [blog.id: []])
        let store = RemoteDocumentStore(api: api)

        _ = try await store.create(
            title: "Field report", body: "Ready to publish.", folder: "Blog")

        let capturedRequest = await api.lastCreate()
        let request = try XCTUnwrap(capturedRequest)
        XCTAssertEqual(request.folderPath, "blog")

        let args = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.markdown.utf8)) as? [String: Any])
        XCTAssertNil(args["kind"])
        XCTAssertNil(args["markdown"])
        XCTAssertEqual(args["title"] as? String, "Field report")
    }

    func testExplicitKindAndLostResponseRetryKeepExactStructuredArguments() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(workspace: workspace(folders: [notes]), manifests: [notes.id: []], commandPath: "Notes/Canonical.textpack")
        await api.loseNextCreateReply()
        let store = RemoteDocumentStore(api: api)
        let created = try await store.create(title: "Explicit", folder: "Notes", kind: "note", idempotencyKey: "stable-key")
        XCTAssertEqual(created.path, "Notes/Canonical.textpack")
        let calls = await api.ranCommands.filter { $0.name == "create_item" }
        XCTAssertEqual(calls.count, 2)
        XCTAssertEqual(calls.first?.argumentsJSON, calls.last?.argumentsJSON)
        let args = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try XCTUnwrap(calls.first).argumentsJSON.utf8)) as? [String: Any])
        XCTAssertEqual(args["kind"] as? String, "note")
        XCTAssertEqual(args["idempotency_key"] as? String, "stable-key")
        XCTAssertNil(args["body"], "No input body should leave the starter available")
    }

    func testCreateAndCaptureUseAuthoritativeServerPath() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "Notes", mode: "notes")
        let api = FakeCLISyncAPI(workspace: workspace(folders: [notes]), manifests: [notes.id: []],
            commandPath: "Notes/Field notes-short-id.textpack")
        let store = RemoteDocumentStore(api: api)
        let created = try await store.create(title: "Field notes", body: "Body", folder: "Notes")
        XCTAssertEqual(created.path, "Notes/Field notes-short-id.textpack")
        let input = try XCTUnwrap(AgentCaptureInput(value: "Observation"))
        let captured = try await store.capture(input, rawValue: "Observation")
        XCTAssertEqual(captured.document.path, created.path)
        let cached = try await store.resolve("created")
        XCTAssertEqual(cached.path, created.path)
    }

    func testCanonicalPathsDecodeFromCommandAndSearchReplies() throws {
        let data = Data(#"{"content":[],"structuredContent":{"item":{"id":"one","title":"Title","hash":"revision","path":"Notes/real.textpack"},"receipt":{"item_id":"one","kind":"note","saved_to":"Notes","title":"Title","path":"Notes/real.textpack"},"results":[{"id":"one","slug":"one","title":"Title","kind":"note","status":"draft","hash":"revision","snippet":"text","path":"Notes/real.textpack"}]}}"#.utf8)
        let reply = try JSONDecoder().decode(TextTextAgentCommandReply.self, from: data)
        XCTAssertEqual(reply.structuredContent?.item?.path, "Notes/real.textpack")
        XCTAssertEqual(reply.structuredContent?.receipt?.path, "Notes/real.textpack")
        XCTAssertEqual(reply.structuredContent?.results?.first?.path, "Notes/real.textpack")
    }

    func testAuthoritativePathValidationFailsClosed() throws {
        for invalid in ["", "/Notes/a.textpack", "../a.textpack", "Notes/../a.textpack", "Notes//a.textpack", "C:/a.textpack", "Notes\\a.textpack", "Notes/a\n.textpack", "Notes/a.md"] {
            XCTAssertThrowsError(try RemoteDocumentStore.commandPath(invalid, fallback: "Notes/safe.textpack"), invalid)
        }
        XCTAssertEqual(try RemoteDocumentStore.commandPath(nil, fallback: "Notes/Older server.textpack"), "Notes/Older server.textpack")
        XCTAssertEqual(try RemoteDocumentStore.commandPath("Notes/café 😀.textpack", fallback: ""), "Notes/café 😀.textpack")
    }

    func testCaptureUsesTheSharedCaptureCommandWithoutForcingAFolder() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "notes", mode: "notes")
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes]),
            manifests: [notes.id: []])
        let store = RemoteDocumentStore(api: api)
        let input = try XCTUnwrap(AgentCaptureInput(value: "A useful observation"))

        let captured = try await store.capture(
            input, rawValue: "A useful observation",
            idempotencyKey: "capture:observation-1")

        XCTAssertEqual(captured.document.path, "notes/Field notes.textpack")
        XCTAssertEqual(
            captured.receipt,
            AgentCaptureReceipt(
                itemId: "created", kind: "note", savedTo: "notes",
                title: "Field notes"))
        let capturedRequest = await api.lastCapture()
        let request = try XCTUnwrap(capturedRequest)
        XCTAssertEqual(request.capture, "A useful observation")
        XCTAssertNil(request.folderPath)
        XCTAssertEqual(request.idempotencyKey, "capture:observation-1")
        let events = await api.recordedEvents()
        XCTAssertEqual(events, ["capture"])
    }

    func testCaptureFallbackUsesAuthoritativeReceiptLocation() async throws {
        let notes = folder(id: "notes", name: "Notes", path: "notes", mode: "notes")
        let archive = folder(
            id: "archive", name: "Archive", path: "notes/archive",
            mode: "notes", parentId: notes.id)
        let api = FakeCLISyncAPI(
            workspace: workspace(folders: [notes, archive]),
            manifests: [notes.id: [], archive.id: []],
            captureReceiptFolderPath: archive.path)
        let store = RemoteDocumentStore(api: api)
        let input = try XCTUnwrap(AgentCaptureInput(value: "A useful observation"))

        let captured = try await store.capture(
            input, rawValue: "A useful observation",
            idempotencyKey: "capture:receipt-location")

        XCTAssertEqual(
            captured.document.path, "notes/archive/Field notes.textpack")
        XCTAssertEqual(captured.document.folderId, "")
        XCTAssertEqual(captured.document.workspaceHandle, "")
        XCTAssertEqual(captured.receipt.savedTo, archive.path)
    }

    func testDeviceCredentialRejectsPlaintextNonLoopbackOrigin() {
        XCTAssertNil(
            DeviceCredentials(
                token: "wsk_secret", serverOrigin: "http://example.com"
            ).validatedServerOrigin)
        XCTAssertNil(
            DeviceCredentials(
                token: "not-a-device-token", serverOrigin: "https://texttext.app"
            ).validatedServerOrigin)
        XCTAssertEqual(
            DeviceCredentials(
                token: "wsk_secret", serverOrigin: "https://texttext.app"
            ).validatedServerOrigin?.absoluteString, "https://texttext.app")
        XCTAssertEqual(
            DeviceCredentials(
                token: "wsk_secret", serverOrigin: "http://127.0.0.1:3000"
            ).validatedServerOrigin?.absoluteString, "http://127.0.0.1:3000")
    }

    func testAgentHeadersRejectOversizedAndControlCharacterValues() {
        XCTAssertEqual(AgentActor.validatedName("  Codex  "), "Codex")
        XCTAssertNil(AgentActor.validatedName(String(repeating: "A", count: 121)))
        XCTAssertNil(AgentActor.validatedName("Codex\u{7f}"))
        XCTAssertEqual(
            AgentActor.validatedIntent("  Tighten this section  "),
            "Tighten this section")
        XCTAssertNil(AgentActor.validatedIntent(String(repeating: "I", count: 501)))
        XCTAssertNil(AgentActor.validatedIntent("intent\nforged-header"))
    }

    private func temporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("texttext-remote-store-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func workspace(folders: [TextTextWorkspaceFolder]) -> TextTextWorkspace {
        TextTextWorkspace(
            blog: TextTextWorkspaceBlog(handle: "ramine", name: "Ramine's blog", username: nil),
            folders: folders)
    }

    private func folder(
        id: String, name: String, path: String, mode: String, parentId: String? = nil
    ) -> TextTextWorkspaceFolder {
        TextTextWorkspaceFolder(
            id: id, name: name, path: path, mode: mode, parentId: parentId)
    }

    private func item(id: String, title: String) -> TextTextManifestItem {
        TextTextManifestItem(
            file: "\(id).textpack", representation: .textpack,
            kind: "note", slug: id, title: title, status: "draft",
            hash: "manifest-\(id)", id: id, date: nil, createdAt: nil,
            updatedAt: nil, url: "/api/sync/v1/files/\(id)")
    }
}

private actor FakeCLISyncAPI: TextTextCLISyncAPI {
    struct UpdateRequest: Sendable {
        let postId: String
        let markdown: String
        let hash: String
        let agentName: String?
        let agentIntent: String?
    }

    struct CreateRequest: Sendable {
        let markdown: String
        let folderPath: String
        let idempotencyKey: String
        let agentName: String?
        let agentIntent: String?
    }

    struct CaptureRequest: Sendable {
        let capture: String
        let folderPath: String?
        let idempotencyKey: String
        let agentName: String?
        let agentIntent: String?
    }

    struct SectionUpdateRequest: Sendable {
        let postId: String
        let section: String
        let expectedBody: String
        let replacementBody: String
        let hash: String
        let agentName: String?
        let agentIntent: String?
    }

    private var canonicalOverride: TextTextCLIInventory?
    func setCanonicalInventory(_ value: TextTextCLIInventory) { canonicalOverride = value }
    private let workspaceValue: TextTextWorkspace
    private var manifests: [String: [TextTextManifestItem]]
    private var contents: [String: (markdown: String, hash: String)]
    private var appendRequests: [(hash: String, key: String, markdown: String)] = []
    private var verifiesAppendRevision = false

    func advanceAppendFixture(to markdown: String, hash: String) {
        contents["recent"] = (markdown, hash)
        verifiesAppendRevision = true
    }
    func recordedAppendRequests() -> [(hash: String, key: String, markdown: String)] { appendRequests }
    private let searchResults: [TextTextAgentSearchResult]
    private let updateResult: Result<TextTextAgentCommandReply, TextTextSyncError>
    private let captureReceiptFolderPath: String?
    private let commandPath: String?
    private var updates: [UpdateRequest] = []
    private var creates: [CreateRequest] = []
    private var loseCreateReply = false
    func loseNextCreateReply() { loseCreateReply = true }
    private var captures: [CaptureRequest] = []
    private var sectionUpdates: [SectionUpdateRequest] = []
    private var readCount = 0
    private var searchQueries: [String] = []
    private var events: [String] = []

    init(
        workspace: TextTextWorkspace,
        manifests: [String: [TextTextManifestItem]],
        contents: [String: (String, String)] = [:],
        searchResults: [TextTextAgentSearchResult] = [],
        captureReceiptFolderPath: String? = nil, commandPath: String? = nil,
        updateResult: Result<TextTextAgentCommandReply, TextTextSyncError>? = nil
    ) {
        self.workspaceValue = workspace
        self.manifests = manifests
        self.contents = contents
        self.searchResults = searchResults
        self.captureReceiptFolderPath = captureReceiptFolderPath
        self.commandPath = commandPath
        self.updateResult =
            updateResult
            ?? .success(
                TextTextAgentCommandReply(
                    item: TextTextAgentCommandItem(id: "updated", title: "Updated", hash: "hash-2"))
            )
    }

    func canonicalCLIInventory(expectedWorkspaceId: String?, expectedAccountId: String?) async -> Result<TextTextCLIInventory, TextTextSyncError> {
        if let canonicalOverride { return .success(canonicalOverride) }
        // Legacy-shaped inputs below are test fixture builders only. Production
        // inventory never invokes the old workspace or folder-manifest routes.
        var entries: [LocalVaultRemoteItem] = []
        for folder in workspaceValue.folders {
            let mapped = TextTextFilename.disambiguate((manifests[folder.id] ?? []).compactMap {
                TextTextItemMapper.item(for: $0, inFolder: folder.id, handle: workspaceValue.blog.handle, readOnly: false)
            })
            for item in mapped {
                if let id = item.serverId {
                    entries.append(.init(itemId: id, relativePath: folder.path + "/" + item.filename, revision: "fixture"))
                }
            }
        }
        return .success(.init(workspaceId: workspaceValue.blog.handle, accountId: "fixture-account", name: workspaceValue.blog.name, folders: workspaceValue.folders.map(\.path), items: entries))
    }

    func workspace() async -> Result<TextTextWorkspace, TextTextSyncError> {
        events.append("workspace")
        return .success(workspaceValue)
    }

    func manifest(folderId: String) async
        -> Result<[TextTextManifestItem], TextTextSyncError>
    {
        events.append("manifest")
        return .success(manifests[folderId] ?? [])
    }

    func fileContent(
        postId: String, representation: TextTextFileRepresentation
    ) async -> Result<TextTextFileContent, TextTextSyncError> {
        guard let value = contents[postId] else { return .failure(.notFound) }
        return .success(
            TextTextFileContent(
                text: value.markdown, hash: value.hash))
    }

    func agentReadItem(
        postId: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        events.append("read")
        readCount += 1
        guard let value = contents[postId] else { return .failure(.notFound) }
        return .success(
            TextTextAgentCommandReply(
                item: TextTextAgentCommandItem(
                    id: postId, title: "Recent", hash: value.hash),
                markdown: value.markdown))
    }

    /// What `texttext do` sent, so a test can assert the command reached the
    /// route rather than that a wrapper existed for it.
    var ranCommands: [(name: String, argumentsJSON: String)] = []

    func agentAvailableCommands(
        agentName: String?, agentIntent: String?
    ) async -> Result<String, TextTextSyncError> {
        events.append("commands")
        return .success(#"{"commands":[{"name":"move_item"}]}"#)
    }

    func agentRunCommand(
        name: String, argumentsJSON: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        events.append("run:\(name)")
        ranCommands.append((name: name, argumentsJSON: argumentsJSON))
        if name == "append_to_item" {
            return .failure(.rejected("The item changed. Read it again before editing."))
        }
        if name == "create_item" {
            let args = (try? JSONSerialization.jsonObject(with: Data(argumentsJSON.utf8))) as? [String: Any] ?? [:]
            let result = await agentCreateItem(markdown: argumentsJSON, folderPath: args["folder_path"] as? String ?? "", idempotencyKey: args["idempotency_key"] as? String ?? "", agentName: agentName, agentIntent: agentIntent)
            if loseCreateReply { loseCreateReply = false; return .failure(.network("lost response")) }
            return result
        }
        return .success(TextTextAgentCommandReply(message: "ok"))
    }

    func agentSearchItems(
        query: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        events.append("search")
        searchQueries.append(query)
        return .success(
            TextTextAgentCommandReply(query: query, results: searchResults))
    }

    func agentCreateItem(
        markdown: String, folderPath: String, idempotencyKey: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        creates.append(
            CreateRequest(
                markdown: markdown, folderPath: folderPath,
                idempotencyKey: idempotencyKey, agentName: agentName,
                agentIntent: agentIntent))
        let created = Self.item(id: "created", title: "Field notes")
        if let folder = workspaceValue.folders.first(where: { $0.path == folderPath }) {
            manifests[folder.id, default: []].append(created)
        }
        if let value = canonicalOverride, let commandPath {
            canonicalOverride = .init(workspaceId: value.workspaceId, accountId: value.accountId, name: value.name, folders: value.folders, items: value.items + [.init(itemId: "created", relativePath: commandPath, revision: "hash-created")])
        }
        return .success(
            TextTextAgentCommandReply(
                item: TextTextAgentCommandItem(
                    id: "created", title: "Field notes", hash: "hash-created", path: commandPath)))
    }

    func agentCaptureItem(
        capture: String, folderPath: String?, idempotencyKey: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        events.append("capture")
        captures.append(
            CaptureRequest(
                capture: capture, folderPath: folderPath,
                idempotencyKey: idempotencyKey, agentName: agentName,
                agentIntent: agentIntent))
        let selected = captureReceiptFolderPath.flatMap { path in
            workspaceValue.folders.first { $0.path == path }
        } ?? folderPath.flatMap { path in
            workspaceValue.folders.first { $0.path == path }
        } ?? workspaceValue.folders.first { $0.mode == "notes" }
        if let selected {
            manifests[selected.id, default: []].append(
                Self.item(id: "created", title: "Field notes"))
        }
        return .success(
            TextTextAgentCommandReply(
                item: TextTextAgentCommandItem(
                    id: "created", title: "Field notes", hash: "hash-created", path: commandPath),
                receipt: TextTextAgentCaptureReceipt(
                    itemId: "created", kind: "note",
                    savedTo: selected?.path ?? "notes", title: "Field notes", path: commandPath)))
    }

    func recordedEvents() -> [String] { events }

    func agentUpdateItem(
        postId: String, markdown: String, ifMatchHash hash: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        updates.append(
            UpdateRequest(
                postId: postId, markdown: markdown, hash: hash,
                agentName: agentName, agentIntent: agentIntent))
        return updateResult
    }

    func agentUpdateItemSection(
        postId: String, section: String, expectedBody: String,
        replacementBody: String, ifMatchHash hash: String,
        agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        sectionUpdates.append(
            SectionUpdateRequest(
                postId: postId, section: section, expectedBody: expectedBody,
                replacementBody: replacementBody, hash: hash,
                agentName: agentName, agentIntent: agentIntent))
        return updateResult
    }

    func agentAppendItem(
        postId: String, markdown: String, ifMatchHash: String,
        idempotencyKey: String, agentName: String?, agentIntent: String?
    ) async -> Result<TextTextAgentCommandReply, TextTextSyncError> {
        appendRequests.append((ifMatchHash, idempotencyKey, markdown))
        if verifiesAppendRevision, contents[postId]?.hash != ifMatchHash {
            return .failure(.rejected("The item changed. Read it again before editing."))
        }
        return .success(
            TextTextAgentCommandReply(
                item: TextTextAgentCommandItem(
                    id: postId, title: "Recent", hash: "hash-appended")))
    }

    func lastPut() -> UpdateRequest? { updates.last }
    func lastCreate() -> CreateRequest? { creates.last }
    func lastCapture() -> CaptureRequest? { captures.last }
    func lastSectionUpdate() -> SectionUpdateRequest? { sectionUpdates.last }
    func commandReadCount() -> Int { readCount }
    func lastSearchQuery() -> String? { searchQueries.last }

    func lastRanCommand() -> (name: String, argumentsJSON: String)? {
        ranCommands.last
    }

    private static func item(id: String, title: String) -> TextTextManifestItem {
        TextTextManifestItem(
            file: "\(id).textpack", representation: .textpack,
            kind: "note", slug: id, title: title, status: "draft",
            hash: "manifest-\(id)", id: id, date: nil, createdAt: nil,
            updatedAt: nil, url: "/api/sync/v1/files/\(id)")
    }
}

private final class ChangingCLIAuthority: @unchecked Sendable {
    private let lock = NSLock()
    private var reads = 0
    private let failAfter: Int
    init(failAfter: Int = 1) { self.failAfter = failAfter }
    func validate() throws {
        lock.lock(); defer { lock.unlock() }
        reads += 1
        if reads > failAfter { throw TextTextCLIError.workspaceUnavailable("fixture account changed") }
    }
}
