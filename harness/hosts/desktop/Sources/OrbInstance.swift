import AppKit
import Darwin

/// Only GUI launches hold the lock. Keep it for the entire event loop so two
/// bundles starting at once cannot both create a panel. The kernel releases
/// it on exit, including a crash. Never use a saved PID to stop another copy.
enum OrbInstance {
    static func acquire(in directory: URL, identifier: String) throws -> FileHandle? {
        let file = directory.appendingPathComponent(identifier + ".orb.lock")
        let fd = open(file.path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_EXLOCK | O_NONBLOCK, 0o600)
        if fd < 0 {
            let code = errno
            if code == EWOULDBLOCK { return nil }
            throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
        }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    @MainActor static func otherCopy(_ identifier: String) -> NSRunningApplication? {
        // Legacy versions predate the lock. Ignore non-UI tools and copies
        // still starting up. Simultaneous new launches serialize on the lock.
        NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first {
            $0.processIdentifier != getpid() && !$0.isTerminated && $0.isFinishedLaunching &&
            $0.activationPolicy != .prohibited
        }
    }

    static func revealName(_ identifier: String) -> Notification.Name {
        Notification.Name(identifier + ".reveal-orb")
    }
}
