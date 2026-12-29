// devnotes-keychain: the only program that touches credential values.
//
// Reads one JSON request on stdin, writes one JSON reply on stdout, exits. Values travel only
// through those pipes, never through arguments (visible in `ps`), files or logs.
//
//   {"op":"set","id":"…","value":"…","label":"…"}   store or replace a value
//   {"op":"has","ids":["…"]}                         which ids have a value (no prompt)
//   {"op":"delete","id":"…"}                          remove a value
//   {"op":"read","ids":["…"],"reason":"…"}           Touch ID (or password), then the values
//   {"op":"copy","id":"…","reason":"…"}              Touch ID, then the clipboard; replies changeCount
//   {"op":"clear","changeCount":N}                   empty the clipboard if nothing was copied since
//
// Items are generic passwords in the login keychain, service "dev.devnotes.credential",
// account = the credential's id. The keychain's own access list trusts this binary only, so other
// programs reading an item get macOS's "wants to use your confidential information" prompt.

import AppKit
import Foundation
import LocalAuthentication
import Security

let service = "dev.devnotes.credential"

func reply(_ obj: [String: Any]) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":false}".utf8)
    FileHandle.standardOutput.write(data)
    exit(0)
}
func fail(_ code: String, _ message: String) -> Never { reply(["ok": false, "code": code, "error": message]) }
func describe(_ status: OSStatus) -> String { (SecCopyErrorMessageString(status, nil) as String?) ?? "OSStatus \(status)" }

func baseQuery(_ id: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: id]
}

func readValue(_ id: String) -> String? {
    var q = baseQuery(id)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = out as? Data else { fail("keychain", describe(status)) }
    return String(data: data, encoding: .utf8)
}

/// Asks for Touch ID, or the login password when Touch ID isn't available. macOS shows
/// "devnotes-keychain is trying to <reason>." so reasons read as a continuation of that.
func authenticate(_ reason: String) {
    let ctx = LAContext()
    var err: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else {
        fail("unavailable", err?.localizedDescription ?? "No Touch ID or password available")
    }
    let done = DispatchSemaphore(value: 0)
    var ok = false
    var message = ""
    ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
        ok = success
        message = error?.localizedDescription ?? ""
        done.signal()
    }
    done.wait()
    if !ok { fail("denied", message.isEmpty ? "Not approved" : message) }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let req = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any], let op = req["op"] as? String else {
    fail("bad-request", "Expected one JSON object with an op")
}
func str(_ key: String) -> String {
    guard let v = req[key] as? String, !v.isEmpty else { fail("bad-request", "Missing \(key)") }
    return v
}
func ids() -> [String] {
    guard let v = req["ids"] as? [String], !v.isEmpty else { fail("bad-request", "Missing ids") }
    return v
}

switch op {
case "set":
    let id = str("id")
    let data = Data(str("value").utf8)
    let update = SecItemUpdate(baseQuery(id) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if update == errSecItemNotFound {
        var add = baseQuery(id)
        add[kSecValueData as String] = data
        add[kSecAttrLabel as String] = "Devnotes: \((req["label"] as? String) ?? id)"
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { fail("keychain", describe(status)) }
    } else if update != errSecSuccess {
        fail("keychain", describe(update))
    }
    reply(["ok": true])

case "has":
    var present: [String] = []
    for id in ids() {
        var q = baseQuery(id)
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        if SecItemCopyMatching(q as CFDictionary, nil) == errSecSuccess { present.append(id) }
    }
    reply(["ok": true, "ids": present])

case "delete":
    let status = SecItemDelete(baseQuery(str("id")) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { fail("keychain", describe(status)) }
    reply(["ok": true])

case "read":
    let wanted = ids()
    authenticate(str("reason"))
    var values: [String: String] = [:]
    for id in wanted {
        guard let v = readValue(id) else { fail("missing", "No value stored for \(id)") }
        values[id] = v
    }
    reply(["ok": true, "values": values])

case "copy":
    let id = str("id")
    authenticate(str("reason"))
    guard let v = readValue(id) else { fail("missing", "No value stored for \(id)") }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(v, forType: .string)
    // Clipboard managers that follow nspasteboard.org skip items marked concealed.
    pb.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
    reply(["ok": true, "changeCount": pb.changeCount])

case "clear":
    guard let n = req["changeCount"] as? Int else { fail("bad-request", "Missing changeCount") }
    let pb = NSPasteboard.general
    if pb.changeCount == n {
        pb.clearContents()
        reply(["ok": true, "cleared": true])
    }
    reply(["ok": true, "cleared": false])

default:
    fail("bad-request", "Unknown op \(op)")
}
