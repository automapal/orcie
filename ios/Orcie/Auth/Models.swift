import Foundation

struct Me: Decodable, Equatable {
    var id: Int
    var name: String?
    var role: String
    var status: String
    var readOnly: Bool?
    var mfaOk: Bool?
    var mfaRequired: Bool?
    var mfaEnrolled: Bool?
    var csrf: String?
    var permissions: [String: Bool]?
    var isOwner: Bool { role == "owner" }
    var needsMFA: Bool { role == "owner" && mfaRequired == true && mfaOk != true }
}

struct ExchangeResponse: Decodable { var ok: Bool?; var csrf: String?; var status: String? }
struct CodeBody: Encodable { var code: String? ; var recovery: String? }
struct ExchangeBody: Encodable { var code: String; var verifier: String }
struct OkResponse: Decodable { var ok: Bool? }
