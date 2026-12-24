"""Build a fixed KiCad board in a private work directory.

python3 board_mcp.py WORKDIR --build  # one local build, using MCP if installed
python3 board_mcp.py WORKDIR          # MCP stdio server, requires mcp>=1.20,<2
"""
import argparse
import asyncio
from importlib.metadata import PackageNotFoundError, version
import os
from pathlib import Path
import subprocess
import sys
import tempfile

BUILD = "build_blender_board"
SCRIPT = Path(__file__).resolve().with_name("blender_board.py")


def mcp_supported():
    """The server uses the 1.x API. With another version, build without MCP."""
    try:
        return version("mcp").split(".")[0] == "1"
    except PackageNotFoundError:
        return False


def build(work, mode):
    """Never take executable, Python source or filesystem paths from tool input."""
    exe = os.environ.get("BLAZE_BLENDER") or "blender"
    cmd = [exe, "--background", "--factory-startup", "--disable-autoexec",
           "--python-exit-code", "1", "--python", str(SCRIPT), "--", str(work)]
    with tempfile.TemporaryFile() as log:
        result = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=log, timeout=120)
        if result.returncode or not all((work / f).is_file() for f in ("board.glb", "board.blend")):
            log.seek(max(0, log.tell() - 1400))
            lines = log.read().decode(errors="replace").splitlines()
            reason = next((s for s in reversed(lines) if "Error:" in s and not s.startswith("Error: script")),
                          f"Exit {result.returncode}. Check the Blender installation and CAD export.")
            raise RuntimeError(f"Blender board export failed. {reason[:400]}")
    with tempfile.NamedTemporaryFile(dir=work, mode="w", delete=False) as stream:
        stream.write(mode)
    Path(stream.name).replace(work / "mode.txt")


async def serve(work):
    from mcp import types
    from mcp.server import Server
    from mcp.server.stdio import stdio_server

    server = Server("blaze-board")
    lock = asyncio.Lock()

    @server.list_tools()
    async def tools():
        return [types.Tool(name=BUILD, description="Label the configured KiCad board in Blender.",
                           inputSchema={"type": "object", "properties": {}, "additionalProperties": False})]

    @server.call_tool()
    async def call(name, arguments):
        if name != BUILD or arguments:
            raise ValueError("Only build_blender_board with no arguments is allowed")
        async with lock:
            await asyncio.to_thread(build, work, "mcp")
        return [types.TextContent(type="text", text="Created board.blend and board.glb")]

    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


async def client(work):
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    params = StdioServerParameters(command=sys.executable, args=["-B", str(Path(__file__).resolve()), str(work)],
                                   env={k: os.environ[k] for k in ("BLAZE_BLENDER",) if k in os.environ})
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            result = await session.call_tool(BUILD, {})
    if result.isError:
        raise RuntimeError(result.content[0].text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workdir", type=Path)
    parser.add_argument("--build", action="store_true")
    args = parser.parse_args()
    work = args.workdir.resolve(strict=True)
    if not work.is_dir():
        parser.error("Expected a private working directory")
    if not args.build:
        asyncio.run(serve(work))
    elif not mcp_supported():
        build(work, "headless")
    else:
        asyncio.run(client(work))


if __name__ == "__main__":
    main()
