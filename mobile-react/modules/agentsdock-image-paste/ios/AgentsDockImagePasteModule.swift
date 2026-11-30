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

  // Copy the provider's temporary file inside its completion block, before UIKit releases it.
  // Keeping original bytes preserves transparency and animated images, without a base64 JS copy.
  static func read(_ provider: NSItemProvider) async throws -> ImageFile {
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

  private static func copyRepresentation(_ provider: NSItemProvider, type: UTType) async throws -> ImageFile {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, error in
        do {
          guard let source else { throw error ?? PasteError.unreadable }
          continuation.resume(returning: try store(type: type) { try FileManager.default.copyItem(at: source, to: $0) })
        } catch { continuation.resume(throwing: error) }
      }
    }
  }

  private static func dataRepresentation(_ provider: NSItemProvider, type: UTType) async throws -> ImageFile {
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

public final class AgentsDockImagePasteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentsDockImagePaste")
    AsyncFunction("readImages") { () async -> [String: Any] in
      let providers = await MainActor.run { UIPasteboard.general.itemProviders.filter(PastedImage.supported) }
      var files: [[String: Any]] = []
      var failures = 0
      for provider in providers {
        do { files.append(try await PastedImage.read(provider).payload) }
        catch { failures += 1 }
      }
      return ["files": files, "failures": failures]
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
      input.pasteDelegate = previousDelegate
      input.pasteConfiguration = previousConfiguration
    }
    input = current
    guard let current else { return }
    previousDelegate = current.pasteDelegate
    previousConfiguration = current.pasteConfiguration
    let configuration = (current.pasteConfiguration?.copy() as? UIPasteConfiguration)
      ?? UIPasteConfiguration(forAccepting: NSString.self)
    configuration.addAcceptableTypeIdentifiers([UTType.image.identifier])
    current.pasteConfiguration = configuration
    current.pasteDelegate = self
  }

  func textPasteConfigurationSupporting(_ supporting: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) {
    let provider = item.itemProvider
    guard PastedImage.supported(provider) else {
      item.setDefaultResult()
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
