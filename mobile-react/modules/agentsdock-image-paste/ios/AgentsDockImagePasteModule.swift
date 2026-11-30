import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

private enum PasteError: LocalizedError {
  case unreadable
  var errorDescription: String? { "Could not load the copied image." }
}

private struct ImageFile {
  let url: URL
  let name: String
  let type: String
  let size: Int

  var payload: [String: Any] {
    ["uri": url.absoluteString, "name": name, "type": type, "size": size]
  }
}

private enum PastedImage {
  static func supported(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
      || provider.canLoadObject(ofClass: UIImage.self)
  }

  // An app can publish raw PNG/JPEG data without vending a UIImage via NSItemProvider.
  // Read the exact advertised representation only after the user invokes Paste.
  @MainActor static func readClipboard() async -> (files: [ImageFile], failures: Int) {
    let board = UIPasteboard.general
    let revision = board.changeCount
    let providers = board.itemProviders
    let count = board.numberOfItems
    var files: [ImageFile] = []
    var failures = 0
    for index in 0..<count {
      guard revision == board.changeCount else { break }
      let indexes = IndexSet(integer: index)
      let types = (board.types(forItemSet: indexes)?.first ?? []).compactMap { UTType($0) }
        .filter { $0.conforms(to: .image) && $0.preferredFilenameExtension != nil }
      if let (type, data) = types.lazy.compactMap({ type -> (UTType, Data)? in
        guard let data = board.data(forPasteboardType: type.identifier, inItemSet: indexes)?.first, !data.isEmpty else { return nil }
        return (type, data)
      }).first {
        do {
          let file = try await Task.detached(priority: .userInitiated) {
            try store(type: type) { try data.write(to: $0, options: .atomic) }
          }.value
          files.append(file)
        } catch { failures += 1 }
      } else if providers.indices.contains(index), supported(providers[index]) {
        do { files.append(try await read(providers[index])) }
        catch { failures += 1 }
      } else if !types.isEmpty { failures += 1 }
    }
    return (files, failures)
  }

  // Copy the provider's temporary file inside its completion block, before UIKit releases it.
  // Keeping original bytes preserves transparency and animated images, without a base64 JS copy.
  @MainActor static func read(_ provider: NSItemProvider) async throws -> ImageFile {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
      .filter { $0.conforms(to: .image) && $0.preferredFilenameExtension != nil && $0.preferredMIMEType != nil }
    for type in types {
      if let file = try? await copyRepresentation(provider, type: type) { return file }
      if let file = try? await dataRepresentation(provider, type: type) { return file }
    }
    guard provider.canLoadObject(ofClass: UIImage.self) else { throw PasteError.unreadable }
    return try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadObject(ofClass: UIImage.self) { object, error in
        do {
          guard let image = object as? UIImage, let data = image.pngData() else { throw error ?? PasteError.unreadable }
          continuation.resume(returning: try store(type: .png) { try data.write(to: $0, options: .atomic) })
        } catch { continuation.resume(throwing: error) }
      }
    }
  }

  @MainActor private static func copyRepresentation(_ provider: NSItemProvider, type: UTType) async throws -> ImageFile {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, error in
        do {
          guard let source else { throw error ?? PasteError.unreadable }
          continuation.resume(returning: try store(type: type) { try FileManager.default.copyItem(at: source, to: $0) })
        } catch { continuation.resume(throwing: error) }
      }
    }
  }

  @MainActor private static func dataRepresentation(_ provider: NSItemProvider, type: UTType) async throws -> ImageFile {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, error in
        do {
          guard let data, !data.isEmpty else { throw error ?? PasteError.unreadable }
          continuation.resume(returning: try store(type: type) { try data.write(to: $0, options: .atomic) })
        } catch { continuation.resume(throwing: error) }
      }
    }
  }

  private static func store(type: UTType, write: (URL) throws -> Void) throws -> ImageFile {
    let manager = FileManager.default
    let directory = manager.temporaryDirectory.appendingPathComponent("AgentsDockPastedImages", isDirectory: true)
    try manager.createDirectory(at: directory, withIntermediateDirectories: true)
    let name = "Pasted image." + (type.preferredFilenameExtension ?? "png")
    let destination = directory.appendingPathComponent(UUID().uuidString).appendingPathExtension(type.preferredFilenameExtension ?? "png")
    do {
      try write(destination)
      let values = try destination.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
      guard values.isRegularFile == true, let size = values.fileSize, size > 0 else { throw PasteError.unreadable }
      return ImageFile(url: destination, name: name, type: type.preferredMIMEType ?? "image/png", size: size)
    } catch {
      try? manager.removeItem(at: destination)
      throw error
    }
  }
}

// UIKit grants this button access to the chosen items even when cross-app reads are restricted.
@MainActor private final class SystemImagePasteController: UIViewController, UIAdaptivePresentationControllerDelegate {
  typealias Result = (files: [ImageFile], failures: Int)?
  private var result: ((Result) -> Void)?
  private var loading = false

  static func choose(from presenter: UIViewController, title: String) async -> Result {
    await withCheckedContinuation { continuation in
      let controller = SystemImagePasteController()
      controller.title = title
      controller.result = { continuation.resume(returning: $0) }
      let navigation = UINavigationController(rootViewController: controller)
      navigation.modalPresentationStyle = .pageSheet
      navigation.sheetPresentationController?.detents = [.custom { _ in 150 }]
      navigation.presentationController?.delegate = controller
      let anchor = presenter.isBeingDismissed || presenter is UIAlertController ? presenter.presentingViewController ?? presenter : presenter
      let show = {
        guard anchor.viewIfLoaded?.window != nil, anchor.presentedViewController == nil else {
          controller.complete(([], 1))
          return
        }
        anchor.present(navigation, animated: true)
      }
      if let transition = presenter.transitionCoordinator, transition.animate(alongsideTransition: nil, completion: { _ in show() }) { return }
      show()
    }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
    pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.image.identifier])
    let button = UIPasteControl(configuration: UIPasteControl.Configuration())
    button.target = self
    button.accessibilityIdentifier = "composer-system-paste"
    button.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(button)
    NSLayoutConstraint.activate([
      button.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      button.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
    ])
  }

  override func canPaste(_ itemProviders: [NSItemProvider]) -> Bool {
    !loading && itemProviders.contains(where: PastedImage.supported)
  }

  override func paste(itemProviders: [NSItemProvider]) {
    guard !loading else { return }
    loading = true
    Task { @MainActor in
      var files: [ImageFile] = []
      var failures = 0
      for provider in itemProviders where PastedImage.supported(provider) {
        do { files.append(try await PastedImage.read(provider)) }
        catch { failures += 1 }
      }
      guard result != nil else {
        for file in files { try? FileManager.default.removeItem(at: file.url) }
        return
      }
      finish((files, failures))
    }
  }

  @objc private func cancel() { finish(nil) }

  private func finish(_ value: Result) {
    dismiss(animated: true) { self.complete(value) }
  }

  private func complete(_ value: Result) {
    let callback = result
    result = nil
    callback?(value)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    complete(nil)
  }
}

public final class AgentsDockImagePasteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentsDockImagePaste")
    AsyncFunction("readImages") { (title: String) async -> [String: Any] in
      var batch = await PastedImage.readClipboard()
      if batch.files.isEmpty, await MainActor.run(body: { UIPasteboard.general.hasImages }),
         let presenter = await MainActor.run(body: { self.appContext?.utilities?.currentViewController() }) {
        guard let chosen = await SystemImagePasteController.choose(from: presenter, title: title) else {
          return ["files": [], "failures": 0, "cancelled": true]
        }
        batch = chosen
      }
      return ["files": batch.files.map(\.payload), "failures": batch.failures]
    }
    View(ComposerImagePasteView.self) {
      Events("onImagePaste")
      Prop("enabled") { (view: ComposerImagePasteView, enabled: Bool) in
        view.pasteEnabled = enabled
      }
    }
  }
}

final class ComposerImagePasteView: ExpoView, UITextPasteDelegate {
  let onImagePaste = EventDispatcher()
  private weak var input: UITextView?
  private weak var previousDelegate: UITextPasteDelegate?
  private var previouslyAllowedAttributes = false
  private var previousConfiguration: UIPasteConfiguration?
  private var generation = 0
  private var pending: Task<Void, Never>?
  var pasteEnabled = false {
    didSet { if pasteEnabled != oldValue { bindInput() } }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bindInput()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    bindInput()
  }

  private func textView(in view: UIView) -> UITextView? {
    if let text = view as? UITextView { return text }
    for child in view.subviews {
      if let text = textView(in: child) { return text }
    }
    return nil
  }

  private func bindInput() {
    let current = window != nil && pasteEnabled ? textView(in: self) : nil
    guard current !== input else { return }
    generation += 1
    if let input, input.pasteDelegate === self {
      input.allowsEditingTextAttributes = previouslyAllowedAttributes
      input.pasteDelegate = previousDelegate
      input.pasteConfiguration = previousConfiguration
    }
    input = current
    guard let current else { return }
    previouslyAllowedAttributes = current.allowsEditingTextAttributes
    previousDelegate = current.pasteDelegate
    previousConfiguration = current.pasteConfiguration
    let configuration = (current.pasteConfiguration?.copy() as? UIPasteConfiguration)
      ?? UIPasteConfiguration(forAccepting: NSString.self)
    configuration.addAcceptableTypeIdentifiers([UTType.image.identifier])
    // On iOS the edit menu and Command-V require this even with public.image in the configuration.
    current.allowsEditingTextAttributes = true
    current.pasteConfiguration = configuration
    current.pasteDelegate = self
  }

  func textPasteConfigurationSupporting(_ supporting: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) {
    let provider = item.itemProvider
    guard PastedImage.supported(provider) else {
      // The composer accepts plain text. A formatted paste should not import fonts or colors.
      let formatted = provider.hasItemConformingToTypeIdentifier(UTType.rtf.identifier)
        || provider.hasItemConformingToTypeIdentifier(UTType.html.identifier)
      if formatted && !previouslyAllowedAttributes && provider.canLoadObject(ofClass: NSString.self) {
        _ = provider.loadObject(ofClass: NSString.self) { value, _ in
          if let string = value as? String { item.setResult(string: string) }
          else { item.setDefaultResult() }
        }
      } else { item.setDefaultResult() }
      return
    }
    item.setNoResult()
    onImagePaste(["preparing": true])
    let owner = generation
    let prior = pending
    pending = Task { @MainActor [weak self] in
      defer { self?.onImagePaste(["preparing": false]) }
      await prior?.value
      guard self?.generation == owner, self?.window != nil else { return }
      do {
        let file = try await PastedImage.read(provider)
        guard self?.generation == owner, self?.window != nil else {
          try? FileManager.default.removeItem(at: file.url)
          return
        }
        self?.onImagePaste(file.payload)
      } catch {
        if self?.generation == owner, self?.window != nil { self?.onImagePaste(["error": error.localizedDescription]) }
      }
    }
  }
}
