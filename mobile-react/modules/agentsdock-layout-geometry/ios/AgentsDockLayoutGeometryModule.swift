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
    }
  }
}

/// Observe the chat pane before keyboard avoidance changes its children's layout.
final class ChatKeyboardCoverageView: ExpoView {
  private let onCoverageChange = EventDispatcher()
  private let probe = KeyboardCoverageProbe()
  private weak var editor: UIView?
  private var sceneIsActive = false
  private var waitingForUncoveredGuide = false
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

  // Called only when attaching to an already-editing window or starting a new
  // keyboard transition. Animation ticks just validate the weak responder.
  private func editingView(in view: UIView) -> UIView? {
    if view.isFirstResponder && view is UIKeyInput { return view }
    for child in view.subviews {
      if let found = editingView(in: child) { return found }
    }
    return nil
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
    // The app ends editing when it resigns active. Never reuse its old editor
    // or guide here. A new editing session or an actual guide movement follows.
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
    guard !waitingForUncoveredGuide, let editor, editor.window === window, editor.isFirstResponder else {
      emit(0)
      return
    }
    let scale = window.traitCollection.displayScale
    emit(scale > 0 ? (height * scale).rounded() / scale : height)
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
