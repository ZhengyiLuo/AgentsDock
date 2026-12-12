import ExpoModulesCore
import UIKit

public final class AgentsDockLayoutGeometryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentsDockLayoutGeometry")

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
  private var lastCovered: Bool?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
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
    lastCovered = nil
    guard let scene = window?.windowScene else {
      emit(false)
      return
    }
    center.addObserver(self, selector: #selector(sceneWillDeactivate), name: UIScene.willDeactivateNotification, object: scene)
    center.addObserver(self, selector: #selector(sceneDidActivate), name: UIScene.didActivateNotification, object: scene)
    setNeedsLayout()
  }

  @objc private func sceneWillDeactivate() { emit(false) }
  @objc private func sceneDidActivate() { setNeedsLayout() }

  override func layoutSubviews() {
    super.layoutSubviews()
    reportCoverage()
  }

  private func reportCoverage() {
    guard window?.windowScene?.activationState == .foregroundActive, bounds.height > 0 else {
      emit(false)
      return
    }
    let restingHeight: CGFloat
    if #available(iOS 17.0, *) {
      restingHeight = 0
    } else {
      restingHeight = safeAreaInsets.bottom
    }
    emit(probe.bounds.height > restingHeight + 0.5)
  }

  private func emit(_ covered: Bool) {
    guard lastCovered != covered else { return }
    lastCovered = covered
    onCoverageChange(["covered": covered])
  }
}

private final class KeyboardCoverageProbe: UIView {
  var onLayout: (() -> Void)?
  override func layoutSubviews() {
    super.layoutSubviews()
    onLayout?()
  }
}
