"""Expand s(N) into calc(var(--screenHeight) * (Npx / 1080)) for MSFS UI scaling."""
import pathlib
import re

here = pathlib.Path(__file__).parent
src = (here / "FenixRmpPanel.src.css").read_text()
out = re.sub(r"\bs\(([\d.]+)\)", r"calc(var(--screenHeight) * (\1px / 1080))", src)
dest = here.parent / "PackageSources/html_ui/InGamePanels/FenixRmpPanel/FenixRmpPanel-v2.css"
dest.write_text(out)
print("wrote", dest, len(out), "bytes")
