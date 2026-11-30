import UIKit

@main
final class App: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Stock", sessionRole: session.role)
        configuration.delegateClass = Scene.self
        return configuration
    }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = Controller()
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class FocusIndicator: UILabel {
    weak var editor: UITextView?
    override var accessibilityValue: String? {
        get { editor?.isFirstResponder == true ? "focused" : "unfocused" }
        set {}
    }
}

final class Controller: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let input = UITextView()
        input.accessibilityIdentifier = "stock-editor"
        input.font = .systemFont(ofSize: 17)
        input.layer.borderWidth = 1
        let focus = FocusIndicator()
        focus.text = "Multiline keyboard control"
        focus.accessibilityIdentifier = "focus-indicator"
        focus.editor = input
        for control in [input, focus] {
            control.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(control)
        }
        NSLayoutConstraint.activate([
            focus.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            focus.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            input.heightAnchor.constraint(equalToConstant: 82),
            input.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            input.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            input.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -4),
        ])
    }
}
