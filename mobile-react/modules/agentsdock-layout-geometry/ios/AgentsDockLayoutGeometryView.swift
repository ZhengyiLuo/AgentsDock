import ExpoModulesCore
import UIKit

private struct LayoutGeometrySnapshot: Equatable {
  let available: Bool
  let bounds: CGRect
  let windowFrame: CGRect
  let divisions: [CGRect]
  let occlusions: [CGRect]
  let horizontalSizeClass: String
  let verticalSizeClass: String

  static let detached = LayoutGeometrySnapshot(
    available: false, bounds: .zero, windowFrame: .zero, divisions: [], occlusions: [],
    horizontalSizeClass: "unspecified", verticalSizeClass: "unspecified"
  )

  var payload: [String: Any] {
    [
      "available": available,
      "bounds": rectPayload(bounds),
      "divisions": divisions.map(rectPayload),
      "occlusions": occlusions.map(rectPayload),
      "horizontalSizeClass": horizontalSizeClass,
      "verticalSizeClass": verticalSizeClass,
    ]
  }
}

private func rectPayload(_ rect: CGRect) -> [String: Double] {
  ["x": Double(rect.minX), "y": Double(rect.minY),
   "width": Double(rect.width), "height": Double(rect.height)]
}

private func finiteRect(_ rect: CGRect) -> Bool {
  rect.origin.x.isFinite && rect.origin.y.isFinite
    && rect.width.isFinite && rect.height.isFinite
    && rect.width > 0 && rect.height > 0
}

private func finiteRegion(_ rect: CGRect, allowLine: Bool) -> Bool {
  rect.origin.x.isFinite && rect.origin.y.isFinite
    && rect.width.isFinite && rect.height.isFinite
    && (allowLine
        ? rect.width >= 0 && rect.height >= 0 && (rect.width > 0 || rect.height > 0)
        : rect.width > 0 && rect.height > 0)
}

private func sizeClassName(_ value: UIUserInterfaceSizeClass) -> String {
  switch value {
  case .compact: return "compact"
  case .regular: return "regular"
  default: return "unspecified"
  }
}

public final class AgentsDockLayoutGeometryView: ExpoView {
  private let onGeometryChange = EventDispatcher()
  private var observedBounds = CGRect.zero
  private var observedWindowFrame = CGRect.zero
  private var pendingSnapshot: LayoutGeometrySnapshot?
  private var emittedSnapshot: LayoutGeometrySnapshot?
  private var emissionScheduled = false
  private var hierarchyGeneration = 0

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    backgroundColor = .clear
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    hierarchyGeneration += 1
    pendingSnapshot = nil
    emittedSnapshot = nil
    emissionScheduled = false
    if window == nil {
      onGeometryChange(LayoutGeometrySnapshot.detached.payload)
    } else {
      setNeedsUpdateConstraints()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    let windowFrame = convert(bounds, to: window)
    if bounds != observedBounds || windowFrame != observedWindowFrame {
      observedBounds = bounds
      observedWindowFrame = windowFrame
      setNeedsUpdateConstraints()
    }
  }

  public override func didMoveToSuperview() {
    super.didMoveToSuperview()
    setNeedsUpdateConstraints()
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsUpdateConstraints()
  }

  public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.horizontalSizeClass != traitCollection.horizontalSizeClass
      || previousTraitCollection?.verticalSizeClass != traitCollection.verticalSizeClass {
      setNeedsUpdateConstraints()
    }
  }

  public override func updateConstraints() {
    if window != nil, finiteRect(bounds) {
      var divisions: [CGRect] = []
      var occlusions: [CGRect] = []
      var available = false
      if #available(iOS 27.1, *) {
        available = true
        // UIKit tracks these reads in updateConstraints and invalidates this
        // pass when regions change, even if the view's size does not change.
        // Default queries return only active regions; their frames already
        // include interaction margins and use this view's coordinate space.
        divisions = validRegions(reservedRegions(kind: .division).map(\.frame), allowLine: true)
        occlusions = validRegions(reservedRegions(kind: .occlusion).map(\.frame))
      }
      queueSnapshot(LayoutGeometrySnapshot(
        available: available, bounds: bounds, windowFrame: convert(bounds, to: window),
        divisions: divisions, occlusions: occlusions,
        horizontalSizeClass: sizeClassName(traitCollection.horizontalSizeClass),
        verticalSizeClass: sizeClassName(traitCollection.verticalSizeClass)
      ))
    }
    super.updateConstraints()
  }

  private func validRegions(_ regions: [CGRect], allowLine: Bool = false) -> [CGRect] {
    regions.filter { finiteRegion($0, allowLine: allowLine) }.compactMap { region -> CGRect? in
      // CGRect.intersection treats zero-thickness dividers as empty. Preserve
      // those active system divisions while rejecting empty occlusions.
      let x = max(region.minX, bounds.minX), y = max(region.minY, bounds.minY)
      let width = min(region.maxX, bounds.maxX) - x
      let height = min(region.maxY, bounds.maxY) - y
      guard width > 0 || (allowLine && region.width == 0 && width == 0),
            height > 0 || (allowLine && region.height == 0 && height == 0),
            width > 0 || height > 0 else { return nil }
      return CGRect(x: x, y: y, width: width, height: height)
    }.sorted {
      if $0.minY != $1.minY { return $0.minY < $1.minY }
      if $0.minX != $1.minX { return $0.minX < $1.minX }
      if $0.width != $1.width { return $0.width < $1.width }
      return $0.height < $1.height
    }
  }

  private func queueSnapshot(_ snapshot: LayoutGeometrySnapshot) {
    guard snapshot != emittedSnapshot || pendingSnapshot != nil else { return }
    pendingSnapshot = snapshot
    guard !emissionScheduled else { return }
    emissionScheduled = true
    let generation = hierarchyGeneration
    DispatchQueue.main.async { [weak self] in
      guard let self, self.hierarchyGeneration == generation, self.window != nil else { return }
      self.emissionScheduled = false
      guard let snapshot = self.pendingSnapshot else { return }
      self.pendingSnapshot = nil
      guard self.bounds == snapshot.bounds,
            self.convert(self.bounds, to: self.window) == snapshot.windowFrame else {
        self.setNeedsUpdateConstraints()
        return
      }
      guard snapshot != self.emittedSnapshot else { return }
      self.emittedSnapshot = snapshot
      self.onGeometryChange(snapshot.payload)
    }
  }
}
