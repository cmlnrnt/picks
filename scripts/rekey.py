"""Change le mot de passe de l'équipe en rechiffrant les données.

    OLD_PASSWORD='ancien' APP_PASSWORD='nouveau' python scripts/rekey.py

Ensuite : mettre à jour le secret APP_PASSWORD du dépôt, pousser docs/data/,
puis lancer le workflow « Construire ». Chaque analyste ressaisit le nouveau mot de passe.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tpcrypto  # noqa: E402

DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")
old, new = os.environ.get("OLD_PASSWORD"), os.environ.get("APP_PASSWORD")
if not old or not new:
    sys.exit("OLD_PASSWORD et APP_PASSWORD sont requis")
salt = tpcrypto.new_salt()
for name in ("picks.enc.json", "prices.enc.json"):
    path = os.path.join(DATA, name)
    env = tpcrypto.read_env(path)
    if env:
        tpcrypto.write_env(path, tpcrypto.encrypt_json(tpcrypto.decrypt_json(env, old), new, salt))
        print("rechiffré", name)
