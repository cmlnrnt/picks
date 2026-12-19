"""Chiffrement partagé entre Python (build, GitHub Actions) et le navigateur.

Format d'un fichier chiffré (JSON) :
    {"v": 1, "kdf": "PBKDF2-SHA256", "iter": 600000,
     "salt": "<base64 16 octets>", "iv": "<base64 12 octets>", "ct": "<base64>"}

La clé AES-GCM 256 bits est dérivée du mot de passe par PBKDF2-SHA256.
Tous les fichiers d'un même déploiement partagent le même sel, pour que le
navigateur ne dérive la clé qu'une fois.
"""
import base64
import json
import os

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ITERATIONS = 600_000
_cache = {}


def b64e(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def b64d(s: str) -> bytes:
    return base64.b64decode(s)


def derive_key(password: str, salt: bytes, iterations: int = ITERATIONS) -> bytes:
    k = (password, salt, iterations)
    if k not in _cache:
        kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
        _cache[k] = kdf.derive(password.encode("utf-8"))
    return _cache[k]


def new_salt() -> bytes:
    return os.urandom(16)


def encrypt_bytes(data: bytes, password: str, salt: bytes) -> dict:
    key = derive_key(password, salt)
    iv = os.urandom(12)
    ct = AESGCM(key).encrypt(iv, data, None)
    return {"v": 1, "kdf": "PBKDF2-SHA256", "iter": ITERATIONS, "salt": b64e(salt), "iv": b64e(iv), "ct": b64e(ct)}


def decrypt_bytes(env: dict, password: str) -> bytes:
    key = derive_key(password, b64d(env["salt"]), int(env.get("iter", ITERATIONS)))
    return AESGCM(key).decrypt(b64d(env["iv"]), b64d(env["ct"]), None)


def encrypt_json(obj, password: str, salt: bytes) -> dict:
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return encrypt_bytes(raw, password, salt)


def decrypt_json(env: dict, password: str):
    return json.loads(decrypt_bytes(env, password).decode("utf-8"))


def read_env(path: str):
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_env(path: str, env: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(env, f, separators=(",", ":"))
    os.replace(tmp, path)


def site_salt(data_dir: str) -> bytes:
    """Sel du déploiement : celui du fichier picks s'il existe, sinon un nouveau."""
    env = read_env(os.path.join(data_dir, "picks.enc.json"))
    return b64d(env["salt"]) if env else new_salt()
