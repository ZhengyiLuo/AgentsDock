import ExpoModulesCore

public final class AgentsDockLayoutGeometryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentsDockLayoutGeometry")

    View(AgentsDockLayoutGeometryView.self) {
      Events("onGeometryChange")
    }
  }
}
