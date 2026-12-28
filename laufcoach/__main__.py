import logging
import threading
import webbrowser

import uvicorn

from . import config
from .api import create_app


def main():
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(message)s")
    if config.PROXY:
        print("Laufcoach läuft und ist über Home Assistant erreichbar.")
        uvicorn.run(create_app(), host="0.0.0.0", port=config.PORT, log_level="warning", proxy_headers=False)
        return
    url = f"http://localhost:{config.PORT}"
    print(f"Laufcoach läuft unter {url}  (Beenden mit Strg+C)")
    threading.Timer(1.2, webbrowser.open, [url]).start()
    uvicorn.run(create_app(), host="127.0.0.1", port=config.PORT, log_level="warning")


if __name__ == "__main__":
    main()
