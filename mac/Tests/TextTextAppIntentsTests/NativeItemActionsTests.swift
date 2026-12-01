import Foundation
import XCTest
@testable import TextTextAppIntents

final class NativeItemActionsTests: XCTestCase {
    final class Server: NativeWorkspaceCommandServer {
        var calls: [(String, [String: Any])] = []
        var fail = false
        var hash: String? = "revision"
        var folder = "Projects/Research"
        var publications: [(String, String, String, Bool, UUID)] = []
        let date = "2026-11-30T12:34:56.789Z"

        func setPublication(workspaceId: String, itemId: String, revision: String, published: Bool, operationId: UUID) throws -> URL? {
            publications.append((workspaceId, itemId, revision, published, operationId))
            return published ? URL(string: "https://example.test/v/workspace/one") : nil
        }
        func command(_ name: String, args: [String: Any]) throws -> [String: Any] {
            calls.append((name, args))
            if fail { throw WorkspaceIntentServerError.conflict }
            switch name {
            case "get_workspace":
                return ["workspace": ["id": "workspace"]]
            case "create_folder":
                return ["status": "folder_created", "relativePath": "Projects"]
            case "list_folders":
                return ["folders": [["id": "folder_identity", "path": "Projects", "title": "Projects"]]]
            case "create_item":
                folder = args["folder_path"] as? String ?? ""
            case "move_item":
                folder = args["folder_path"] as! String
                return ["status": "moved", "itemId": "one", "relativePath": itemPath]
            default: break
            }
            var item: [String: Any] = ["id": "one", "title": "Note", "kind": "note",
                                       "path": itemPath, "folder_path": folder, "updated_at": date]
            item["hash"] = hash
            if args["kind"] as? String == "bookmark" {
                item["kind"] = "bookmark"
                item["source_url"] = (args["fields"] as? [String: Any])?["sourceUrl"]
            }
            if name == "search" { return ["results": [item]] }
            if name == "list_items" { return ["items": [item]] }
            return ["item": item]
        }

        private var itemPath: String {
            folder.isEmpty ? "Note.textpack" : "\(folder)/Note.textpack"
        }
    }
    func testCreateUsesCommandAndPrivateNoteKind() throws {
        let server = Server()
        let result = try NativeItemActions(server: server).create(title: "Title", body: "Body", folder: "Notes")
        XCTAssertEqual(result.id, "one")
        XCTAssertEqual(server.calls.first?.0, "create_item")
        XCTAssertEqual(server.calls.first?.1["kind"] as? String, "note")
        XCTAssertEqual(server.calls.first?.1["folder_path"] as? String, "Notes")
        XCTAssertNotNil(server.calls.first?.1["idempotency_key"])
    }
    func testNewNoteAndBookmarkFileAtRootWithoutChoosingAFolder() throws {
        let server = Server()
        let actions = try NativeItemActions(server: server)
        let note = try actions.create(title: "Root note", body: "Text", folder: "")
        let url = try XCTUnwrap(URL(string: "https://example.test/receipt"))
        let bookmark = try actions.createBookmark(from: url, title: nil, folder: "")
        XCTAssertEqual(note.folderPath, "")
        XCTAssertEqual(bookmark.folderPath, "")
        XCTAssertEqual(bookmark.sourceURL, url)
        XCTAssertEqual(server.calls.map { $0.0 }, ["create_item", "create_item"])
        XCTAssertNil(server.calls[0].1["folder_path"])
        XCTAssertEqual(server.calls[1].1["folder_path"] as? String, "")
    }

    func testAppendReadsAndPassesVersionToSharedAppend() throws {
        let server = Server()
        _ = try NativeItemActions(server: server).append(id: "one", text: "More")
        XCTAssertEqual(server.calls.map { $0.0 }, ["read_item", "append_to_item"])
        XCTAssertEqual(server.calls.last?.1["if_match_hash"] as? String, "revision")
        XCTAssertEqual(server.calls.last?.1["markdown"] as? String, "More")
    }
    func testAppendRefusesMissingVersion() throws {
        let server = Server(); server.hash = nil
        XCTAssertThrowsError(try NativeItemActions(server: server).append(id: "one", text: "More"))
        XCTAssertEqual(server.calls.count, 1)
    }
    func testAppendPropagatesConflict() throws {
        let server = Server(); server.fail = true
        XCTAssertThrowsError(try NativeItemActions(server: server).append(id: "one", text: "More"))
    }
    func testSearchUsesServerAndClampsLimit() throws {
        let server = Server()
        XCTAssertEqual(try NativeItemActions(server: server).search(query: "body", limit: 500).count, 1)
        XCTAssertEqual(server.calls.first?.0, "search")
        XCTAssertEqual(server.calls.first?.1["limit"] as? Int, 50)
    }
    func testOpenResolvesAccessBeforeReturningDeepLink() throws {
        let server = Server()
        XCTAssertEqual(try NativeItemActions(server: server).open(id: "one").absoluteString, "texttext-app://item/one")
        XCTAssertEqual(server.calls.first?.0, "read_item")
        server.fail = true
        XCTAssertThrowsError(try NativeItemActions(server: server).open(id: "one"))
    }
    func testFolderUsesRootAndReturnsServerIdentity() throws {
        let server = Server()
        let folder = try NativeItemActions(server: server).createFolder(name: "Projects", parentPath: "")
        XCTAssertEqual(server.calls.map { $0.0 }, ["create_folder", "list_folders"])
        XCTAssertEqual(server.calls.first?.1["parent_path"] as? String, "")
        XCTAssertEqual(folder.id, "folder_identity")
    }

    func testBookmarkUsesSelectedFolderAndKeepsSourceURL() throws {
        let server = Server()
        let actions = try NativeItemActions(server: server)
        let url = try XCTUnwrap(URL(string: "https://example.test/article"))
        let bookmark = try actions.createBookmark(from: url, title: nil, folder: "Projects/Research")
        XCTAssertEqual(bookmark.sourceURL, url)
        XCTAssertEqual(bookmark.kind, "bookmark")
        XCTAssertEqual(server.calls.first?.1["folder_path"] as? String, "Projects/Research")
        XCTAssertEqual(server.calls.first?.1["title"] as? String, "example.test")
        let credentialed = try XCTUnwrap(URL(string: "https://user:password@example.test"))
        XCTAssertThrowsError(try actions.createBookmark(from: credentialed, title: nil, folder: ""))
        XCTAssertEqual(server.calls.count, 1)
    }

    func testMoveToRootUsesCurrentPathAndVersionAndReopensByID() throws {
        let server = Server()
        let actions = try NativeItemActions(server: server)
        let moved = try actions.moveDocument(id: "one", toFolder: "")
        XCTAssertEqual(moved.relativePath, "Note.textpack")
        XCTAssertEqual(server.calls.map { $0.0 }, ["read_item", "move_item", "read_item"])
        XCTAssertEqual(server.calls[1].1["path"] as? String, "Projects/Research/Note.textpack")
        XCTAssertEqual(server.calls[1].1["if_match_hash"] as? String, "revision")
        XCTAssertEqual(server.calls[1].1["folder_path"] as? String, "")
        XCTAssertEqual(try actions.moveDocument(id: "one", toFolder: ""), moved)
        XCTAssertEqual(server.calls.map { $0.0 }.filter { $0 == "move_item" }.count, 1)
    }

    func testRecentUsesServerOrderAndParsesModificationDate() throws {
        let server = Server()
        let recent = try NativeItemActions(server: server).recentDocuments(limit: 1000)
        XCTAssertNotNil(recent.first?.modifiedDate)
        XCTAssertEqual(recent.first?.folderPath, "Projects/Research")
        XCTAssertEqual(server.calls.first?.0, "list_items")
        XCTAssertEqual(server.calls.first?.1["sort"] as? String, "modified")
        XCTAssertEqual(server.calls.first?.1["limit"] as? Int, 100)
    }

    func testDocumentPickerUsesBoundedWorkspaceRecentsAndDoesNotRetainThemAfterSignOut() async throws {
        let server = Server()
        let previous = NativeWorkspaceCommandRegistry.makeServer
        defer { NativeWorkspaceCommandRegistry.makeServer = previous }
        NativeWorkspaceCommandRegistry.makeServer = { server }

        let query = TextTextDocumentEntityQuery()
        let documents = try await query.suggestedEntities()
        XCTAssertEqual(documents.map(\.id), ["one"])
        XCTAssertEqual(documents.first?.folderPath, "Projects/Research")
        XCTAssertEqual(server.calls.map { $0.0 }, ["list_items"])
        XCTAssertEqual(server.calls.first?.1["sort"] as? String, "modified")
        XCTAssertEqual(server.calls.first?.1["limit"] as? Int, 20)

        NativeWorkspaceCommandRegistry.makeServer = { nil }
        do {
            _ = try await query.suggestedEntities()
            XCTFail("A signed-out picker must not return documents")
        } catch {
            XCTAssertEqual(error as? WorkspaceIntentError, .notSignedIn)
        }
        XCTAssertEqual(server.calls.count, 1)
    }

    func testPublicationUsesOwnerWorkspaceAndCurrentItemVersion() throws {
        let server = Server()
        let actions = try NativeItemActions(server: server)
        let published = try actions.setPublication(id: "one", published: true)
        let draft = try actions.setPublication(id: "one", published: false)
        XCTAssertEqual(published.status, "published")
        XCTAssertEqual(published.publishedURL?.path, "/v/workspace/one")
        XCTAssertEqual(draft.status, "draft")
        XCTAssertNil(draft.publishedURL)
        XCTAssertEqual(server.calls.map { $0.0 }, ["read_item", "get_workspace", "read_item", "get_workspace"])
        XCTAssertEqual(server.publications.first?.0, "workspace")
        XCTAssertEqual(server.publications.first?.1, "one")
        XCTAssertEqual(server.publications.first?.2, "revision")
        XCTAssertEqual(server.publications.map { $0.3 }, [true, false])
    }

    func testEmptyInputsDoNotMutate() throws {
        let server = Server(); let actions = try NativeItemActions(server: server)
        XCTAssertThrowsError(try actions.create(title: "  ", body: "", folder: ""))
        XCTAssertThrowsError(try actions.append(id: "one", text: "  "))
        XCTAssertTrue(server.calls.isEmpty)
    }
}
