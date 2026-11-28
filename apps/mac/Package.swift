// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Signal99Pager",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "Signal99Pager", targets: ["Signal99Pager"]),
    ],
    targets: [
        .executableTarget(
            name: "Signal99Pager",
            path: "Sources/Signal99Pager"
        ),
        .testTarget(
            name: "Signal99PagerTests",
            dependencies: ["Signal99Pager"],
            path: "Tests/Signal99PagerTests"
        ),
    ]
)
