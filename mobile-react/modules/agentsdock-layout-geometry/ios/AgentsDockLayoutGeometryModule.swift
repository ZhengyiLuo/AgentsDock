import ExpoModulesCore
import UIKit

public final class AgentsDockLayoutGeometryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentsDockLayoutGeometry")
    Constant("measuredChatKeyboardInset") { true }

    View(AgentsDockLayoutGeometryView.self) {
      Events("onGeometryChange")
    }

    View(ChatKeyboardCoverageView.self) {
      Events("onCoverageChange")
      Prop("appActive") { (view: ChatKeyboardCoverageView, active: Bool) in
        if active { view.reconcileActiveWindow() }
      }
    }

    View(ChatKeyboardShortcutsView.self) {
      Events("onHardwareSubmit")
    }

    View(ChatNavigationKeysView.self) {
      Events("onNavigationCommand")
      Prop("labels") { (view: ChatNavigationKeysView, labels: [String: String]) in
        view.labels = labels
      }
    }

    View(ChatSwitcherKeysView.self) {
      Events("onSwitcherCommand")
    }
  }
}

@MainActor
private func editingView(in view: UIView) -> UIView? {
  if view.isFirstResponder && view is UIKeyInput { return view }
  for child in view.subviews {
    if let found = editingView(in: child) { return found }
  }
  return nil
}

final class ChatKeyboardShortcutsView: ExpoView {
  private let onHardwareSubmit = EventDispatcher()
  private lazy var submitCommand: UIKeyCommand = {
    let command = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(submitMessage(_:)))
    command.wantsPriorityOverSystemBehavior = true
    return command
  }()

  override var keyCommands: [UIKeyCommand]? { [submitCommand] }

  private var canSubmit: Bool {
    guard window?.windowScene?.activationState == .foregroundActive,
          let input = editingView(in: self) as? UITextView else { return false }
    return input.isEditable && input.markedTextRange == nil
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(submitMessage(_:)) { return canSubmit }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc private func submitMessage(_ command: UIKeyCommand) {
    guard command.modifierFlags.isEmpty, canSubmit else { return }
    onHardwareSubmit()
  }
}

private let chatNavigationCommand = Notification.Name("AgentsDockChatNavigationCommand")

private extension UIViewController {
  @objc func agentsDockNavigateChat(_ command: UIKeyCommand) {
    guard presentedViewController == nil, let window = viewIfLoaded?.window,
          window.isKeyWindow, window.windowScene?.activationState == .foregroundActive,
          let action = command.propertyList as? String else { return }
    if let input = editingView(in: window) as? UITextInput, input.markedTextRange != nil { return }
    NotificationCenter.default.post(name: chatNavigationCommand, object: self, userInfo: ["command": action])
  }
}

final class ChatNavigationKeysView: ExpoView {
  private let onNavigationCommand = EventDispatcher()
  private weak var host: UIViewController?
  private var commands: [UIKeyCommand] = []
  var labels: [String: String] = [:] {
    didSet { if labels != oldValue { installCommands() } }
  }

  override var canBecomeFirstResponder: Bool { true }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let center = NotificationCenter.default
    center.removeObserver(self)
    installCommands()
    guard let window, let scene = window.windowScene else { return }
    center.addObserver(self, selector: #selector(scheduleIdleFocus), name: UIWindow.didBecomeKeyNotification, object: window)
    center.addObserver(self, selector: #selector(scheduleIdleFocus), name: UIScene.didActivateNotification, object: scene)
    for name in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification,
                 UIResponder.keyboardDidHideNotification] {
      center.addObserver(self, selector: #selector(scheduleIdleFocus), name: name, object: nil)
    }
    scheduleIdleFocus()
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      self?.scheduleIdleFocus()
    }
  }

  @objc private func scheduleIdleFocus() {
    DispatchQueue.main.async { [weak self] in
      guard let self, let host = self.host else { return }
      if let transition = host.presentedViewController?.transitionCoordinator ?? host.transitionCoordinator,
         transition.animate(alongsideTransition: nil, completion: { [weak self] _ in
           DispatchQueue.main.async { self?.focusIfIdle() }
         }) { return }
      self.focusIfIdle()
    }
  }

  private func focusIfIdle() {
    guard !isFirstResponder, let window, window.isKeyWindow,
          window.windowScene?.activationState == .foregroundActive,
          let host, host.presentedViewController == nil, editingView(in: window) == nil else { return }
    becomeFirstResponder()
  }

  private func installCommands() {
    NotificationCenter.default.removeObserver(self, name: chatNavigationCommand, object: host)
    for command in commands { host?.removeKeyCommand(command) }
    commands.removeAll()
    host = window?.rootViewController
    guard let host, !labels.isEmpty else { return }
    NotificationCenter.default.addObserver(self, selector: #selector(navigate(_:)), name: chatNavigationCommand, object: host)
    let bindings: [(String, String, UIKeyModifierFlags)] = [
      ("switchChat", "p", .command),
      ("previousChat", UIKeyCommand.inputLeftArrow, [.alternate, .command]),
      ("nextChat", UIKeyCommand.inputRightArrow, [.alternate, .command]),
      ("previousWorkspace", UIKeyCommand.inputLeftArrow, [.control, .command]),
      ("nextWorkspace", UIKeyCommand.inputRightArrow, [.control, .command]),
    ]
    for (name, input, modifiers) in bindings {
      guard let label = labels[name] else { continue }
      let command = UIKeyCommand(title: label, action: #selector(UIViewController.agentsDockNavigateChat(_:)),
                                 input: input, modifierFlags: modifiers, propertyList: name)
      command.wantsPriorityOverSystemBehavior = true
      commands.append(command)
      host.addKeyCommand(command)
    }
  }

  @objc private func navigate(_ note: Notification) {
    guard let name = note.userInfo?["command"] as? String, labels[name] != nil else { return }
    onNavigationCommand(["command": name])
  }
}

final class ChatSwitcherKeysView: ExpoView {
  private let onSwitcherCommand = EventDispatcher()
  private lazy var bindings: [UIKeyCommand] = [
    shortcut(UIKeyCommand.inputUpArrow, "up"),
    shortcut(UIKeyCommand.inputDownArrow, "down"),
    shortcut(UIKeyCommand.inputEscape, "escape"),
    shortcut("p", "focus", .command),
  ]

  private func shortcut(_ input: String, _ name: String, _ modifiers: UIKeyModifierFlags = []) -> UIKeyCommand {
    let command = UIKeyCommand(title: "", action: #selector(moveSelection(_:)),
                               input: input, modifierFlags: modifiers, propertyList: name)
    command.wantsPriorityOverSystemBehavior = true
    return command
  }

  override var keyCommands: [UIKeyCommand]? { bindings }

  private var canNavigate: Bool {
    guard window?.windowScene?.activationState == .foregroundActive,
          let input = editingView(in: self) as? UITextInput else { return false }
    return input.markedTextRange == nil
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(moveSelection(_:)) { return canNavigate }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc private func moveSelection(_ command: UIKeyCommand) {
    guard canNavigate, let name = command.propertyList as? String else { return }
    onSwitcherCommand(["command": name])
  }
}

/// Observe the chat pane before keyboard avoidance changes its children's layout.
final class ChatKeyboardCoverageView: ExpoView {
  private let onCoverageChange = EventDispatcher()
  private let probe = KeyboardCoverageProbe()
  private weak var editor: UIView?
  private var sceneIsActive = false
  private var waitingForUncoveredGuide = false
  private var windowSize: CGSize = .zero
  private weak var lastVisibleEditor: UIView?
  private weak var editorAcrossResize: UIView?
  private var resizeDeadline: CFTimeInterval = 0
  private var lastInset: CGFloat?
  private var displayLink: CADisplayLink?
  private var sampleUntil: CFTimeInterval = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    keyboardLayoutGuide.followsUndockedKeyboard = false
    if #available(iOS 17.0, *) {
      keyboardLayoutGuide.usesBottomSafeArea = false
    }
    // A constrained child receives layout even when only the keyboard moves.
    // The default guide follows a docked keyboard and ignores a floating one.
    probe.translatesAutoresizingMaskIntoConstraints = false
    addSubview(probe)
    NSLayoutConstraint.activate([
      probe.leftAnchor.constraint(equalTo: leftAnchor),
      probe.widthAnchor.constraint(equalToConstant: 1),
      probe.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
      probe.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    probe.onLayout = { [weak self] in self?.reportCoverage() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let center = NotificationCenter.default
    center.removeObserver(self)
    stopSampling()
    lastInset = nil
    editor = nil
    waitingForUncoveredGuide = false
    windowSize = window?.bounds.size ?? .zero
    lastVisibleEditor = nil
    editorAcrossResize = nil
    sceneIsActive = window?.windowScene?.activationState == .foregroundActive
    emit(0)
    guard let window, let scene = window.windowScene else { return }
    center.addObserver(self, selector: #selector(sceneWillDeactivate), name: UIScene.willDeactivateNotification, object: scene)
    center.addObserver(self, selector: #selector(sceneDidActivate), name: UIScene.didActivateNotification, object: scene)
    for name in [UITextView.textDidBeginEditingNotification, UITextField.textDidBeginEditingNotification] {
      center.addObserver(self, selector: #selector(editingBegan(_:)), name: name, object: nil)
    }
    for name in [UITextView.textDidEndEditingNotification, UITextField.textDidEndEditingNotification] {
      center.addObserver(self, selector: #selector(editingEnded(_:)), name: name, object: nil)
    }
    for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillShowNotification,
                 UIResponder.keyboardWillHideNotification, UIResponder.keyboardDidHideNotification] {
      center.addObserver(self, selector: #selector(keyboardTransition(_:)), name: name, object: nil)
    }
    if sceneIsActive { editor = editingView(in: window) }
    setNeedsLayout()
  }

  @objc private func sceneWillDeactivate() {
    sceneIsActive = false
    stopSampling()
    editor = nil
    waitingForUncoveredGuide = true
    emit(0)
  }

  @objc private func sceneDidActivate() {
    sceneIsActive = true
    reconcileActiveWindow()
  }

  fileprivate func reconcileActiveWindow() {
    guard let window, window.windowScene?.activationState == .foregroundActive else { return }
    // JS may have cleared its inset while scene activation was in flight. Replay
    // a fresh measurement even when the native value itself hasn't changed.
    lastInset = nil
    editor = editingView(in: window)
    setNeedsLayout()
    reportCoverage()
  }

  @objc private func editingBegan(_ note: Notification) {
    guard sceneIsActive, let view = note.object as? UIView, view.window === window else { return }
    editor = view
    reportCoverage()
  }

  @objc private func editingEnded(_ note: Notification) {
    guard let view = note.object as? UIView, view === editor else { return }
    editor = nil
    emit(0)
  }

  @objc private func keyboardTransition(_ note: Notification) {
    guard sceneIsActive, let window, window.windowScene?.activationState == .foregroundActive else { return }
    if let screen = note.object as? UIScreen, screen !== window.windowScene?.screen { return }
    if let local = note.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? NSNumber, !local.boolValue { return }
    if note.name == UIResponder.keyboardDidHideNotification {
      stopSampling()
      waitingForUncoveredGuide = true
      emit(0)
      // A hide can arrive before Auto Layout finishes. Keep zero until the
      // guide has actually returned to its resting position.
      reportCoverage()
      return
    }
    if editor?.isFirstResponder != true { editor = editingView(in: window) }
    guard editor != nil else { emit(0); return }
    // UIKit can animate the layout guide without laying out our child on every
    // frame. Sample its presentation during that transition, never the cached
    // keyboard frame from the notification.
    let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
    sampleUntil = CACurrentMediaTime() + min(max(0, duration), 1.5) + 0.12
    if displayLink == nil {
      let link = CADisplayLink(target: self, selector: #selector(samplePresentation))
      link.preferredFramesPerSecond = 60
      link.add(to: .main, forMode: .common)
      displayLink = link
    }
    reportCoverage()
  }

  @objc private func samplePresentation() {
    if CACurrentMediaTime() >= sampleUntil { stopSampling() }
    reportCoverage()
  }

  private func stopSampling() {
    displayLink?.invalidate()
    displayLink = nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    reportCoverage()
  }

  private func reportCoverage() {
    guard sceneIsActive, let window, window.windowScene?.activationState == .foregroundActive, bounds.height > 0 else {
      emit(0)
      return
    }
    if windowSize != window.bounds.size {
      windowSize = window.bounds.size
      editorAcrossResize = lastVisibleEditor
      // A posture change can hide the old keyboard and present the new one
      // without the layout guide or the retained responder ever going away.
      resizeDeadline = CACurrentMediaTime() + 2
      editor = editingView(in: window)
    }
    let restingHeight: CGFloat
    if #available(iOS 17.0, *) { restingHeight = 0 }
    else { restingHeight = safeAreaInsets.bottom }
    let frame = (displayLink != nil ? probe.layer.presentation()?.frame : nil) ?? probe.frame
    let height = min(bounds.height, max(0, bounds.maxY - frame.minY))
    guard frame.height > 0, height > restingHeight + 0.5 else {
      waitingForUncoveredGuide = false
      emit(0)
      return
    }
    guard let editor, editor.window === window, editor.isFirstResponder else {
      emit(0)
      return
    }
    if waitingForUncoveredGuide {
      guard editor === editorAcrossResize, CACurrentMediaTime() <= resizeDeadline,
            windowGuideMatchesPane(in: window) else {
        emit(0)
        return
      }
      waitingForUncoveredGuide = false
    }
    lastVisibleEditor = editor
    let scale = window.traitCollection.displayScale
    emit(scale > 0 ? (height * scale).rounded() / scale : height)
  }

  private func windowGuideMatchesPane(in window: UIWindow) -> Bool {
    // UIWindow's own guide may be CGRect.zero on Duo. The root content
    // view continues reporting the physical docked keyboard through a resize.
    guard let root = window.rootViewController?.viewIfLoaded, root.window === window else { return false }
    let guide = root.keyboardLayoutGuide.layoutFrame
    guard guide.height > root.safeAreaInsets.bottom + 0.5, abs(guide.maxY - root.bounds.maxY) <= 1 else { return false }
    let intersection = root.convert(guide, to: self).intersection(bounds)
    guard !intersection.isNull, intersection.width >= bounds.width - 1,
          abs(intersection.maxY - bounds.maxY) <= 1 else { return false }
    return abs(intersection.height - probe.bounds.height) <= 1
  }

  private func emit(_ inset: CGFloat) {
    guard lastInset != inset else { return }
    lastInset = inset
    // Keep the boolean for bundles using the earlier native view contract.
    onCoverageChange(["covered": inset > 0, "inset": inset])
  }
}

private final class KeyboardCoverageProbe: UIView {
  var onLayout: (() -> Void)?
  override func layoutSubviews() {
    super.layoutSubviews()
    onLayout?()
  }
}
