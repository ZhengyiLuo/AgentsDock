import ExpoModulesCore
import Foundation
import UIKit

public final class AgentsDockVoiceSocketModule: Module, @unchecked Sendable {
  // Accessed only from Expo's main queue functions and the main delegate queue.
  private var current: VoiceSocket?

  public func definition() -> ModuleDefinition {
    Name("AgentsDockVoiceSocket")
    Events("onVoiceSocket")

    AsyncFunction("open") { (id: String, url: String, protocols: [String]) in
      MainActor.assumeIsolated { self.open(id: id, url: url, protocols: protocols) }
    }.runOnQueue(.main)

    AsyncFunction("send") { (id: String, text: String) in
      if self.current?.id == id { self.current?.send(text) }
    }.runOnQueue(.main)

    AsyncFunction("callConnected") { (id: String) in
      MainActor.assumeIsolated {
        if self.current?.id == id { self.current?.activity.callConnected() }
      }
    }.runOnQueue(.main)

    AsyncFunction("setMuted") { (id: String, muted: Bool) in
      MainActor.assumeIsolated {
        if self.current?.id == id { self.current?.activity.setMuted(muted) }
      }
    }.runOnQueue(.main)

    AsyncFunction("close") { (id: String) in
      if self.current?.id == id { self.current?.end() }
    }.runOnQueue(.main)

    OnCreate {
      DispatchQueue.main.async {
        if self.current == nil { VoiceActivityController.endOrphans() }
      }
    }
    OnAppBecomesActive { DispatchQueue.main.async { self.current?.activity.presentIfNeeded() } }
    OnStopObserving("onVoiceSocket") { DispatchQueue.main.async { self.current?.end() } }
    OnDestroy { DispatchQueue.main.async { self.current?.end() } }
  }

  @MainActor private func open(id: String, url: String, protocols: [String]) {
    guard current == nil, !id.isEmpty, UIApplication.shared.applicationState != .background,
          let endpoint = VoiceSocket.endpoint(url, protocols: protocols) else {
      sendEvent("onVoiceSocket", ["id": id, "state": "error"])
      return
    }
    let socket = VoiceSocket(id: id) { [weak self] state, data in
      if state == "error" || state == "closed" { self?.current = nil }
      var body = ["id": id, "state": state]
      body["data"] = data
      if state == "open" { body["protocol"] = VoiceSocket.name }
      self?.sendEvent("onVoiceSocket", body)
    }
    current = socket
    socket.open(endpoint, protocols: protocols)
  }
}

// This socket only carries voice signaling. Never send browser credentials,
// follow redirects with the token subprotocol, or surface raw system errors.
private final class VoiceSocket: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  static let name = "agentsdock.voice.v1"
  let id: String
  let activity = VoiceActivityController()
  private let emit: (String, String?) -> Void
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var connected = false

  init(id: String, emit: @escaping (String, String?) -> Void) {
    self.id = id
    self.emit = emit
  }

  static func endpoint(_ value: String, protocols: [String]) -> URL? {
    guard protocols.count == 2, protocols[0] == name,
          protocols[1].utf8.count <= 8192,
          protocols[1].range(of: #"\Aagentsdock-token\.[A-Za-z0-9_-]+\z"#, options: .regularExpression) != nil,
          let parts = URLComponents(string: value),
          parts.scheme == "wss" || parts.scheme == "ws",
          let host = parts.host, !host.isEmpty,
          parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
          (1...65535).contains(parts.port ?? 443) else { return nil }
    // Allow an existing reverse-proxy prefix, but no escaped separators,
    // traversal, extra suffixes, or calls to other AgentsServer endpoints.
    let path = parts.percentEncodedPath
    guard path.range(of: #"\A/(?:[A-Za-z0-9._~-]+/)*api/sessions/[A-Za-z0-9_-]+/voice/ws\z"#,
                     options: .regularExpression) != nil,
          !path.contains("/./"), !path.contains("/../") else { return nil }
    return parts.url
  }

  func open(_ endpoint: URL, protocols: [String]) {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.httpAdditionalHeaders = nil
    let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
    self.session = session
    let task = session.webSocketTask(with: endpoint, protocols: protocols)
    task.maximumMessageSize = 128 * 1024
    self.task = task
    task.resume()
  }

  func send(_ text: String) {
    guard let task, connected, text.utf8.count <= 64 * 1024 else { return end(error: true) }
    task.send(.string(text)) { [weak self] error in
      if error != nil { DispatchQueue.main.async { [weak self] in self?.end(error: true) } }
    }
  }

  private func receive() {
    task?.receive { [weak self] result in
      DispatchQueue.main.async { [weak self] in
        guard let self, self.connected else { return }
        guard case .success(.string(let text)) = result else { return self.end(error: true) }
        self.emit("message", text)
        self.receive()
      }
    }
  }

  func end(error: Bool = false) {
    guard let task else { return }
    self.task = nil
    connected = false
    MainActor.assumeIsolated { activity.end() }
    task.cancel(with: .normalClosure, reason: nil)
    session?.invalidateAndCancel()
    session = nil
    emit(error ? "error" : "closed", nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                  didOpenWithProtocol selected: String?) {
    guard task === webSocketTask else { return }
    guard selected == Self.name else { return end(error: true) }
    connected = true
    emit("open", nil)
    receive()
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                  didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    end(error: closeCode != .normalClosure)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    end(error: error != nil || !connected)
  }
}
