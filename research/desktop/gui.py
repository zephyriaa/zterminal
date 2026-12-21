#!/usr/bin/env python3
"""Native GTK 3 launcher for ZTerminal Research Helper on Linux."""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk  # noqa: E402

HELPER_HOME = Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local" / "share"))) / "zterminal-helper"
DATA_DIR = HELPER_HOME / "data"
PAIRING_PATH = DATA_DIR / "pairing.json"
ICON_PATH = HELPER_HOME / "zterminal-icon.png"
VENV_PYTHON = HELPER_HOME / ".venv" / "bin" / "python"
SERVER_SCRIPT = HELPER_HOME / "app" / "server.py"
PORT = 47321


def port_in_use(port=PORT):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.2)
        return sock.connect_ex(("127.0.0.1", port)) == 0


class HelperWindow(Gtk.Window):
    def __init__(self):
        super().__init__(title="ZTerminal Research Helper")
        self.set_default_size(430, 310)
        self.set_resizable(False)
        self.set_position(Gtk.WindowPosition.CENTER)
        self.set_border_width(18)
        if ICON_PATH.exists():
            try:
                self.set_icon_from_file(str(ICON_PATH))
            except GLib.Error:
                pass

        self.proc = None
        self.current_code = ""
        self.copied_until = 0.0
        self.port_conflict = False

        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        self.add(root)

        # Header with ZTerminal logo + title
        header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        root.pack_start(header, False, False, 0)

        if ICON_PATH.exists():
            try:
                pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(ICON_PATH), 42, 42, True)
                header.pack_start(Gtk.Image.new_from_pixbuf(pixbuf), False, False, 0)
            except GLib.Error:
                pass

        title_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        header.pack_start(title_box, True, True, 0)

        title = Gtk.Label()
        title.set_markup("<span size='large' weight='bold'>ZTerminal Research Helper</span>")
        title.set_halign(Gtk.Align.START)
        title_box.pack_start(title, False, False, 0)

        self.status_label = Gtk.Label(label="Starting local service...")
        self.status_label.set_halign(Gtk.Align.START)
        title_box.pack_start(self.status_label, False, False, 0)

        # Pairing code card
        frame = Gtk.Frame()
        frame.set_shadow_type(Gtk.ShadowType.IN)
        root.pack_start(frame, True, True, 0)

        code_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        code_box.set_border_width(16)
        frame.add(code_box)

        hint = Gtk.Label()
        hint.set_markup("<span size='small'>Enter this 8-digit code in <b>Python Strategy → Connect Helper</b></span>")
        hint.set_halign(Gtk.Align.CENTER)
        code_box.pack_start(hint, False, False, 0)

        self.code_label = Gtk.Label()
        self.code_label.set_markup("<span font_family='monospace' size='24000' weight='bold'>--------</span>")
        self.code_label.set_selectable(True)
        code_box.pack_start(self.code_label, True, True, 4)

        self.expiry_label = Gtk.Label(label="")
        self.expiry_label.set_halign(Gtk.Align.CENTER)
        code_box.pack_start(self.expiry_label, False, False, 0)

        # Action buttons
        btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        root.pack_start(btn_row, False, False, 0)

        self.copy_btn = Gtk.Button(label="Copy Code")
        self.copy_btn.get_style_context().add_class("suggested-action")
        self.copy_btn.connect("clicked", self.on_copy)
        btn_row.pack_start(self.copy_btn, True, True, 0)

        self.new_btn = Gtk.Button(label="New Code")
        self.new_btn.connect("clicked", self.on_new_code)
        btn_row.pack_start(self.new_btn, True, True, 0)

        quit_btn = Gtk.Button(label="Stop & Quit")
        quit_btn.connect("clicked", lambda *_: self.close())
        btn_row.pack_start(quit_btn, False, False, 0)

        footer = Gtk.Label()
        footer.set_markup("<span size='small' foreground='#888888'>Bound to 127.0.0.1:47321 · Closing this window stops the helper</span>")
        footer.set_halign(Gtk.Align.CENTER)
        root.pack_start(footer, False, False, 0)

        self.connect("delete-event", self.on_close)
        self.start_server()
        GLib.timeout_add(300, self.poll_state)

    def start_server(self):
        if port_in_use():
            self.port_conflict = True
            self.status_label.set_markup("<span foreground='#e5a50a'>Port 47321 is already in use (another Helper may be running)</span>")
            self.copy_btn.set_sensitive(False)
            self.new_btn.set_sensitive(False)
            return
        self.proc = subprocess.Popen(
            [str(VENV_PYTHON), "-B", str(SERVER_SCRIPT), "--launcher", "--data-dir", str(DATA_DIR)],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            text=True,
        )

    def poll_state(self):
        if self.port_conflict:
            return False
        if self.proc and self.proc.poll() is not None:
            self.status_label.set_markup("<span foreground='#e01b24'>Helper service exited unexpectedly</span>")
            self.copy_btn.set_sensitive(False)
            self.new_btn.set_sensitive(False)
            return False

        if self.copied_until and time.monotonic() >= self.copied_until:
            self.copied_until = 0.0
            self.copy_btn.set_label("Copy Code")

        if PAIRING_PATH.exists():
            try:
                data = json.loads(PAIRING_PATH.read_text(encoding="utf-8"))
                code = str(data.get("code", ""))
                self.current_code = code
                formatted = f"{code[:4]} {code[4:]}" if len(code) == 8 else code
                self.code_label.set_markup(f"<span font_family='monospace' size='24000' weight='bold'>{GLib.markup_escape_text(formatted)}</span>")

                now_ms = int(time.time() * 1000)
                last_seen = int(data.get("lastSeen") or 0)
                if now_ms - last_seen <= 15_000:
                    self.status_label.set_markup("<span foreground='#2ec27e' weight='bold'>Browser connected</span> · 127.0.0.1:47321")
                else:
                    self.status_label.set_markup("<span foreground='#3584e4' weight='bold'>Ready</span> · Listening on 127.0.0.1:47321")

                if data.get("locked"):
                    self.expiry_label.set_text("Code locked after 5 failed attempts — click New Code")
                elif data.get("consumed"):
                    self.expiry_label.set_text("Code paired — click New Code to pair another browser")
                else:
                    rem = max(0, (int(data.get("expiresAt") or 0) - now_ms) // 1000)
                    if rem > 0:
                        self.expiry_label.set_text(f"Expires in {rem // 60}:{rem % 60:02d}")
                    else:
                        self.expiry_label.set_text("Code expired — click New Code")
            except (OSError, ValueError):
                pass
        return True

    def on_copy(self, _btn):
        if not self.current_code:
            return
        clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        clipboard.set_text(self.current_code, -1)
        clipboard.store()
        self.copy_btn.set_label("Copied!")
        self.copied_until = time.monotonic() + 1.8

    def on_new_code(self, _btn):
        if self.proc and self.proc.poll() is None and self.proc.stdin:
            try:
                self.proc.stdin.write("new-code\n")
                self.proc.stdin.flush()
            except OSError:
                pass

    def on_close(self, *_args):
        if self.proc and self.proc.poll() is None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
                self.proc.wait(timeout=3)
            except Exception:
                self.proc.terminate()
        Gtk.main_quit()
        return False


def main():
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    win = HelperWindow()
    win.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
