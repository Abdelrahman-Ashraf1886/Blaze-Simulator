"""Connect an explicitly selected local v1 controller to a Blaze SITL listener."""
import argparse
import socket
import subprocess
import threading
from pathlib import Path


def relay(program, port):
    # Controller stdout is binary. Diagnostics go to the inherited stderr.
    with socket.create_connection(("127.0.0.1", port), timeout=5) as link:
        child = subprocess.Popen([str(program.resolve(strict=True))],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE)

        def to_engine():
            try:
                while chunk := child.stdout.read1(4096):
                    link.sendall(chunk)
            except OSError:
                pass
            finally:
                try:
                    link.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

        sender = threading.Thread(target=to_engine, daemon=True)
        sender.start()
        try:
            while chunk := link.recv(4096):
                child.stdin.write(chunk)
                child.stdin.flush()
            child.stdin.close()
            return child.wait(timeout=3)
        finally:
            if child.poll() is None:
                child.kill()
            child.wait()
            sender.join(timeout=2)
            child.stdout.close()
            child.stdin.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("program", type=Path, help="Trusted local executable using binary stdin and stdout")
    parser.add_argument("--port", type=int, default=4570)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("expected a TCP port from 1 to 65535")
    raise SystemExit(relay(args.program, args.port))
