import AVFoundation
import ExpoModulesCore
@preconcurrency import Speech
import UIKit

// Expo can tear down a module on a different queue. All mutable state and
// all Speech/AVAudioSession operations are confined to the main actor.
public final class AgentsDockDictationModule: Module, @unchecked Sendable {
  @MainActor private var active: Dictation?

  public func definition() -> ModuleDefinition {
    Name("AgentsDockDictation")
    Events("onDictation")

    AsyncFunction("start") { (id: String, locale: String) in
      MainActor.assumeIsolated { self.start(id: id, locale: locale) }
    }.runOnQueue(.main)

    AsyncFunction("stop") { (id: String) in
      MainActor.assumeIsolated {
        if self.active?.id == id { self.active?.stop() }
      }
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (id: String) in
      MainActor.assumeIsolated {
        if self.active?.id == id { self.active?.cancel() }
      }
    }.runOnQueue(.main)

    OnStopObserving("onDictation") {
      DispatchQueue.main.async { self.active?.cancel() }
    }
    OnDestroy {
      DispatchQueue.main.async { self.active?.cancel() }
    }
  }

  @MainActor private func start(id: String, locale: String) {
    if let active {
      if active.id != id {
        sendEvent("onDictation", ["id": id, "state": "error", "code": "busy"])
      }
      return
    }
    active = Dictation(id: id, locale: locale) { [weak self] state, text, code in
      if state != "listening" && state != "partial" { self?.active = nil }
      var body = ["id": id, "state": state]
      body["text"] = text
      body["code"] = code
      self?.sendEvent("onDictation", body)
    }
    active?.start()
  }
}

// Each request owns its own callbacks. Ending a request releases it even if a
// system permission alert or a recognizer callback is still outstanding.
@MainActor
private final class Dictation {
  let id: String
  private let locale: String
  private let emit: (String, String?, String?) -> Void
  private var observers: [NSObjectProtocol] = []
  private var requestingAccess = false
  private var ended = false
  private var finishing = false
  private var partial = ""
  private var recognizer: SFSpeechRecognizer?
  private var task: SFSpeechRecognitionTask?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var engine: AVAudioEngine?
  private var restoreAudio: (() -> Void)?

  init(id: String, locale: String, emit: @escaping (String, String?, String?) -> Void) {
    self.id = id
    self.locale = locale
    self.emit = emit
  }

  func start() {
    for key in ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"] {
      guard let reason = Bundle.main.object(forInfoDictionaryKey: key) as? String,
            !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return fail("unavailable")
      }
    }
    observe(UIApplication.didEnterBackgroundNotification) { $0.fail("interrupted") }
    observe(UIApplication.didBecomeActiveNotification) { $0.authorize() }
    authorize()
  }

  private func observe(_ name: Notification.Name, object: Any? = nil,
                       action: @escaping @MainActor @Sendable (Dictation) -> Void) {
    let token = NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) {
      [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !self.ended else { return }
        action(self)
      }
    }
    observers.append(token)
  }

  // The app briefly becomes inactive for each permission alert. Resume only
  // when the same request is current and the app has returned to the foreground.
  private func authorize() {
    guard !ended, !requestingAccess, !finishing, task == nil else { return }
    guard UIApplication.shared.applicationState != .background else { return fail("interrupted") }
    guard UIApplication.shared.applicationState == .active else { return }
    let speech = SFSpeechRecognizer.authorizationStatus()
    if speech == .denied || speech == .restricted { return fail("permission") }
    let mic: Bool?
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: mic = true
      case .undetermined: mic = nil
      default: mic = false
      }
    } else {
      switch AVAudioSession.sharedInstance().recordPermission {
      case .granted: mic = true
      case .undetermined: mic = nil
      default: mic = false
      }
    }
    if mic == false { return fail("permission") }
    if mic == true && speech == .authorized { return listen() }
    requestingAccess = true
    let response: @Sendable (Bool) -> Void = { [weak self] granted in
      DispatchQueue.main.async { [weak self] in
        guard let self, !self.ended else { return }
        self.requestingAccess = false
        if granted { self.authorize() } else { self.fail("permission") }
      }
    }
    if mic == true {
      SFSpeechRecognizer.requestAuthorization { response($0 == .authorized) }
    } else if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: response)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(response)
    }
  }

  private func listen() {
    let speech = locale.isEmpty ? SFSpeechRecognizer() : SFSpeechRecognizer(locale: Locale(identifier: locale))
    guard let speech, speech.isAvailable else { return fail("unavailable") }
    self.recognizer = speech
    speech.queue = .main
    let audio = AVAudioSession.sharedInstance()
    let previous = (audio.category, audio.mode, audio.categoryOptions)
    do {
      try audio.setCategory(.record, mode: .measurement, options: [.allowBluetoothHFP])
      restoreAudio = {
        guard audio.category == .record, audio.mode == .measurement else { return }
        try? audio.setActive(false, options: .notifyOthersOnDeactivation)
        try? audio.setCategory(previous.0, mode: previous.1, options: previous.2)
      }
      try audio.setActive(true)
      guard audio.isInputAvailable else { return fail("unavailable") }
      let engine = AVAudioEngine()
      let node = engine.inputNode
      let format = node.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else { return fail("unavailable") }
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.taskHint = .dictation
      request.shouldReportPartialResults = true
      request.requiresOnDeviceRecognition = speech.supportsOnDeviceRecognition
      request.addsPunctuation = true
      try Self.installTap(node, request)
      self.engine = engine
      self.request = request
      engine.prepare()
      try engine.start()
      task = speech.recognitionTask(with: request) { [weak self] result, error in
        let text = result?.bestTranscription.formattedString
        let final = result?.isFinal == true
        DispatchQueue.main.async {
          self?.receive(text, final: final, error: error as NSError?)
        }
      }
      observe(UIApplication.willResignActiveNotification) { $0.fail("interrupted") }
      observe(AVAudioSession.interruptionNotification) { $0.fail("interrupted") }
      observe(AVAudioSession.mediaServicesWereResetNotification) { $0.fail("interrupted") }
      observe(.AVAudioEngineConfigurationChange, object: engine) {
        if !$0.finishing { $0.fail("interrupted") }
      }
      emit("listening", nil, nil)
      // Leave time for a final result before Speech's one-minute limit.
      DispatchQueue.main.asyncAfter(deadline: .now() + 55) { [weak self] in self?.stop() }
    } catch {
      fail("unavailable")
    }
  }

  // AVAudioEngine invokes the tap off the main actor. Stream directly into
  // Speech without holding a recording or sending audio across the JS bridge.
  private nonisolated static func installTap(_ node: AVAudioInputNode,
                                            _ request: SFSpeechAudioBufferRecognitionRequest) throws {
    #if compiler(>=6.4)
    if #available(iOS 27.0, *) {
      try node.installAudioTap(onBus: 0, bufferSize: 4096, format: nil) { buffer, _ in
        request.append(AVAudioPCMBuffer(copying: buffer))
      }
      return
    }
    #endif
    node.installTap(onBus: 0, bufferSize: 4096, format: nil) { buffer, _ in request.append(buffer) }
  }

  private func receive(_ text: String?, final: Bool, error: NSError?) {
    guard !ended else { return }
    if let text, !text.isEmpty, text != partial {
      partial = text
      if !final { emit("partial", text, nil) }
    }
    if final { return complete() }
    guard let error else { return }
    if finishing || (error.domain == "kAFAssistantErrorDomain" && error.code == 1110) {
      complete()
    } else {
      fail(recognizer?.isAvailable == false ? "unavailable" : "failed")
    }
  }

  func stop() {
    guard !ended, !finishing else { return }
    guard task != nil else { return cancel() }
    finishing = true
    releaseMicrophone()
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.complete() }
  }

  private func releaseMicrophone() {
    engine?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    engine = nil
    request?.endAudio()
    request = nil
    restoreAudio?()
    restoreAudio = nil
  }

  private func complete() {
    let text = partial.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return fail("noSpeech") }
    finish("final", text: text)
  }

  func cancel() { finish("cancelled") }
  private func fail(_ code: String) { finish("error", code: code) }

  private func finish(_ state: String, text: String? = nil, code: String? = nil) {
    guard !ended else { return }
    ended = true
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    observers.removeAll()
    releaseMicrophone()
    task?.cancel()
    task = nil
    recognizer = nil
    emit(state, text, code)
  }
}
