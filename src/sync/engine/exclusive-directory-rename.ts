import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
// Node's rename has no no-replace flag for directories. Use the kernel's
// exclusive rename on the hosted Linux runtime and the Mac development host.
const exclusiveRename = `
import ctypes, errno, os, sys

libc = ctypes.CDLL(None, use_errno=True)
def parent_and_leaf(path):
    parts = os.fsencode(path).split(b"/")
    fd = os.open(b"/", os.O_RDONLY | os.O_DIRECTORY)
    for part in parts[1:-1]:
        if part in (b"", b".", b".."):
            sys.exit(2)
        next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        os.close(fd)
        fd = next_fd
    return fd, parts[-1]

source_parent, source = parent_and_leaf(sys.argv[1])
destination_parent, destination = parent_and_leaf(sys.argv[2])
if sys.platform == "linux":
    syscall = libc.renameat2
    syscall.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    result = syscall(source_parent, source, destination_parent, destination, 1)
elif sys.platform == "darwin":
    syscall = libc.renameatx_np
    syscall.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    result = syscall(source_parent, source, destination_parent, destination, 0x00000004 | 0x00000010)
else:
    sys.exit(2)
if result != 0:
    sys.exit(17 if ctypes.get_errno() == errno.EEXIST else 2)
`;

export async function renameDirectoryExclusively(source: string, destination: string): Promise<boolean> {
  try {
    await execute("/usr/bin/python3", ["-I", "-c", exclusiveRename, source, destination], { timeout: 10_000, maxBuffer: 4096 });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 17) return false;
    throw new Error("Exclusive folder publication is unavailable.");
  }
}
