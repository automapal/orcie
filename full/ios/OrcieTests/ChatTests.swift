import XCTest
@testable import Orcie

final class ChatTests: XCTestCase {
    let owner = Me(id: 1, name: "S", role: "owner", status: "approved", readOnly: false, mfaOk: true, mfaRequired: true, mfaEnrolled: true, csrf: "c", permissions: nil)
    let member = Me(id: 2, name: "M", role: "member", status: "approved", readOnly: false, mfaOk: false, mfaRequired: false, mfaEnrolled: false, csrf: "c", permissions: nil)
    func msg(_ seq: Int, _ from: String, at: TimeInterval = 1_700_000_000, sender: Sender? = nil) -> Message { Message(seq: seq, from: from, text: "t\(seq)", at: Date(timeIntervalSince1970: at), sender: sender) }

    func testDecodesStateShape() throws {
        let j = #"""
        {"agents":[{"name":"alice","model":"m","kind":"claude","profile":{}},{"name":"bob","kind":"external","online":false}],
         "conversations":[{"id":"room:a","kind":"room","title":"general","members":["alice"],"last":{"seq":3,"from":"alice","text":"hi","at":"2026-11-23T10:00:00.123Z"},"count":3,"mode":"parallel","inbound":[1,3]},
                          {"id":"alice+bob","kind":"dm","title":"alice ↔ bob","members":["alice","bob"],"last":null,"count":0,"inbound":[]}]}
        """#
        let s = try JSONDecoder().decode(StateResponse.self, from: Data(j.utf8))
        XCTAssertEqual(s.agents.count, 2); XCTAssertEqual(s.agents[1].online, false)
        XCTAssertEqual(s.conversations[0].last?.seq, 3)
        XCTAssertTrue(s.conversations[0].isRoom); XCTAssertTrue(s.conversations[1].isAgentPair)
        XCTAssertEqual(s.conversations[1].displayTitle, "alice & bob")
    }
    func testDecodesMessageWithActivityAndFilesIgnoringUnknown() throws {
        let j = #"{"seq":5,"from":"user","text":"x","at":"2026-11-23T10:00:00Z","activity":[{"id":"1","name":"say","input":"{}"}],"files":[{"id":"f","name":"a.txt","size":3}],"sender":{"id":1,"name":"S","role":"owner"},"hop":1}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(j.utf8))
        XCTAssertEqual(m.files?.first?.name, "a.txt"); XCTAssertEqual(m.sender?.id, 1)
    }
    func testLiveEventParsing() {
        XCTAssertEqual(LiveEvent.parse(#"{"type":"state"}"#), .state)
        XCTAssertEqual(LiveEvent.parse(#"{"type":"typing","conv":"c","agent":"a","on":true}"#), .typing(conv: "c", agent: "a", on: true))
        if case .message(let c, let m)? = LiveEvent.parse(#"{"type":"message","conv":"c","msg":{"seq":2,"from":"a","text":"yo","at":"2026-11-23T10:00:00Z"}}"#) { XCTAssertEqual(c, "c"); XCTAssertEqual(m.seq, 2) } else { XCTFail() }
        XCTAssertNil(LiveEvent.parse(#"{"type":"browser"}"#))
        XCTAssertNil(LiveEvent.parse("not json"))
        XCTAssertNil(LiveEvent.parse(#"{"type":"message","conv":"c"}"#))
    }
    func testIsMineAndNames() {
        let l = ChatLogic(me: owner)
        XCTAssertTrue(l.isMine(msg(1, "user")))
        XCTAssertEqual(l.whoName(msg(1, "user")), "You")
        XCTAssertEqual(l.whoName(msg(2, "alice")), "alice")
        XCTAssertEqual(l.whoName(msg(3, "user", sender: Sender(id: 2, name: "Mia", role: "member"))), "Mia")
        let lm = ChatLogic(me: member)
        XCTAssertFalse(lm.isMine(msg(1, "user")))
        XCTAssertEqual(lm.whoName(msg(1, "user")), "Owner")
        XCTAssertTrue(lm.isMine(msg(4, "user", sender: Sender(id: 2, name: "M", role: "member"))))
    }
    func testUnread() {
        let c = ConvSummary(id: "x", kind: "room", title: "x", members: [], last: nil, count: 3, inbound: [1, 2, 3])
        let l = ChatLogic(me: owner)
        XCTAssertEqual(l.unread(c, readAt: [:], open: nil), 3)
        XCTAssertEqual(l.unread(c, readAt: ["x": 2], open: nil), 1)
        XCTAssertEqual(l.unread(c, readAt: [:], open: "x"), 0)
    }
    func testGroupingRules() {
        XCTAssertTrue(ChatLogic.isGrouped(msg(2, "a", at: 1_700_000_100), after: msg(1, "a", at: 1_700_000_000)))
        XCTAssertFalse(ChatLogic.isGrouped(msg(2, "a", at: 1_700_000_400), after: msg(1, "a", at: 1_700_000_000))) 
        XCTAssertFalse(ChatLogic.isGrouped(msg(2, "b", at: 1_700_000_100), after: msg(1, "a", at: 1_700_000_000)))
        XCTAssertFalse(ChatLogic.isGrouped(msg(2, "a"), after: nil))
        XCTAssertFalse(ChatLogic.isGrouped(msg(2, "system"), after: msg(1, "system")))
    }
    func testMergeDedupesAndOrders() {
        let base = [msg(1, "a"), msg(3, "a")]
        XCTAssertEqual(ChatLogic.merge(base, adding: msg(3, "a")).count, 2)
        XCTAssertEqual(ChatLogic.merge(base, adding: msg(2, "a")).map(\.seq), [1, 2, 3])
    }
    func testMarkdownIsInlineAndNeverHTML() {
        let a = InlineText.attributed("**bold** <b>x</b>")
        XCTAssertTrue(String(a.characters).contains("<b>x</b>")) 
    }
    func testPathEncoding() {
        XCTAssertEqual(ConversationModel.enc("dm:alice"), "dm%3Aalice")
        XCTAssertEqual(ConversationModel.enc("a+b"), "a%2Bb")
        XCTAssertEqual(ConversationModel.enc("room/x"), "room%2Fx")
    }
}
