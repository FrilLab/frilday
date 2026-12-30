"""Drive only the installed FrilDay process on the runner's private AT-SPI bus."""

import sys
import time

import pyatspi


def descendants(node):
    yield node
    for child in node:
        if child is not None:
            yield from descendants(child)


def buttons(process_id):
    for application in pyatspi.Registry.getDesktop(0):
        if application.get_process_id() != process_id:
            continue
        for frame in application:
            if frame is not None:
                for node in descendants(frame):
                    if node.getRole() in (pyatspi.ROLE_PUSH_BUTTON, pyatspi.ROLE_TOGGLE_BUTTON):
                        yield frame.name, node


def wait_button(process_id, name, mini, activate=True):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            for title, button in buttons(process_id):
                if ("미니 타이머" in title) != mini or button.name != name:
                    continue
                if not button.getState().contains(pyatspi.STATE_ENABLED):
                    continue
                if activate:
                    print("Activate", name, title, flush=True)
                    if not button.queryAction().doAction(0):
                        raise ValueError(f"Could not activate {name}")
                return
        except (RuntimeError, IndexError):
            # WebKit replaced a view during enumeration.
            pass
        time.sleep(0.2)
    raise TimeoutError(f"Could not find enabled button '{name}' in FrilDay (mini={mini})")


if __name__ == "__main__":
    pid = int(sys.argv[1])
    if sys.argv[2:] == ["recovery"]:
        wait_button(pid, "Try again", mini=False, activate=False)
        sys.exit(0)
    wait_button(pid, "미니 타이머 열기", mini=False)
    wait_button(pid, "재개", mini=True)
    wait_button(pid, "일시정지", mini=False)
    wait_button(pid, "재개", mini=True, activate=False)
    wait_button(pid, "마치기", mini=True)
