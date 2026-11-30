import XCTest
import UIKit

final class DuoInstalledAppTests: XCTestCase {
    func testStockMultilineKeyboardThroughRotation() throws {
        let device = XCUIDevice.shared
        device.orientation = .portrait
        let app = XCUIApplication(bundleIdentifier: "local.agentsdock.stockkeyboard")
        app.launch()
        let input = app.textViews["stock-editor"]
        let indicator = app.staticTexts["focus-indicator"]
        XCTAssertTrue(input.waitForExistence(timeout: 20))
        input.tap()
        let draft = "Stock multiline\nSecond line\nThird line"
        input.typeText(draft)
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            if orientation != .portrait { device.orientation = orientation }
            let landscape = orientation == .landscapeLeft
            let window = app.windows.firstMatch
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate { _,_ in
                (window.frame.width > window.frame.height) == landscape
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for:[changed],timeout:20), .completed)
            let key = app.keyboards.keys.matching(NSPredicate(format:"label ==[c] %@", "a")).firstMatch
            let hasKey = key.waitForExistence(timeout:8) && key.isHittable
            let focused = indicator.value as? String == "focused"
            let retained = input.value as? String == draft
            print("AGENTSDOCK_STOCK_KEYBOARD landscape=\(landscape) softwareKey=\(hasKey) focused=\(focused) draftRetained=\(retained)")
            XCTAssertTrue(retained)
            if !landscape { XCTAssertTrue(hasKey); XCTAssertTrue(focused) }
        }
    }
}
