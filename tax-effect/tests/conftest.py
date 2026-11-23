import importlib
import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path):
    """データを空のフォルダに置いた、新しいツール（Web API）"""
    os.environ["TAXNOTE_DATA"] = str(tmp_path)
    import taxnote.app as appmod
    importlib.reload(appmod)
    return TestClient(appmod.app)
