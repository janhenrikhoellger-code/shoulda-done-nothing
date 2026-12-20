import pathlib, sys
root = pathlib.Path(__file__).parent
calc = (root / "src/calc.js").read_text()
app = (root / "src/app.js").read_text()
html = (root / "src/template.html").read_text().replace("/*CALC*/", calc).replace("/*APP*/", app)
out = root / "dist"
out.mkdir(exist_ok=True)
(out / "index.html").write_text(html)
import shutil
shutil.copytree(root / "src/fonts", out / "fonts", dirs_exist_ok=True)
print("built", out / "index.html", len(html), "bytes")
