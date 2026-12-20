import hashlib
import json
import pathlib
import re
import sys
import tarfile
import urllib.request

commit = "e8bb237def4ce555a606a45edba22666e31df248"
root = pathlib.Path("tmp/findver")
archive = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path("tmp/findver-pinned.tar.gz")
if not archive.exists():
    archive.parent.mkdir(parents=True, exist_ok=True)
    urllib.request.urlretrieve("https://codeload.github.com/yilunzhao/FinDVer/tar.gz/" + commit, archive)

prefix = "FinDVer-" + commit + "/"
with tarfile.open(archive, "r:gz") as source:
    labels = source.extractfile(prefix + "data/testmini.json").read()
    if hashlib.sha256(labels).hexdigest() != "09ffb848fec6cc38c7df153500f63388fa5fb7d9bc78300690ddbb83fa4e403a":
        raise ValueError("Unexpected testmini split")
    names = {row["report"] for row in json.loads(labels)}
    (root / "data").mkdir(parents=True, exist_ok=True)
    (root / "financial_reports").mkdir(exist_ok=True)
    (root / "data/testmini.json").write_bytes(labels)
    for member in source:
        name = member.name.rsplit("/", 1)[-1]
        if name not in names or member.name != prefix + "financial_reports/" + name:
            continue
        if not member.isfile() or not re.fullmatch(r"[\w.-]+\.json", name):
            raise ValueError("Invalid report path")
        (root / "financial_reports" / name).write_bytes(source.extractfile(member).read())
        names.remove(name)
    if names:
        raise ValueError("Missing reports")
print("FinDVer testmini ready. The benchmark verifies report hashes before publishing results.")
