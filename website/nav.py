"""The documentation's sidebar: groups of pages, in reading order.

`slug` is the page's file in content/ (without .md) and its address under /docs.
`links` are optional entries shown under a page that jump to a part of it; the
HTTP API uses them to list its endpoints.
"""

NAV = [
    {"title": "Getting started", "pages": [
        {"slug": "", "title": "Introduction"},
        {"slug": "quickstart", "title": "Quickstart"},
        {"slug": "flash", "title": "Flash a board"},
    ]},
    {"title": "Core concepts", "pages": [
        {"slug": "rounds", "title": "How a round works"},
        {"slug": "models", "title": "Models and specs"},
        {"slug": "pairing", "title": "Pairing"},
        {"slug": "privacy", "title": "Privacy and trust"},
    ]},
    {"title": "Device", "pages": [
        {"slug": "device", "title": "Device library"},
    ]},
    {"title": "Phone", "pages": [
        {"slug": "phone", "title": "Phone library"},
        {"slug": "phone-api", "title": "API reference"},
        {"slug": "training", "title": "Training with TensorFlow.js"},
        {"slug": "simulation", "title": "Simulated device"},
    ]},
    {"title": "Server", "pages": [
        {"slug": "server", "title": "Server library"},
        {"slug": "http-api", "title": "HTTP API", "links": [
            {"title": "Register a phone", "method": "POST", "path": "/api/clients/register", "anchor": "register-a-phone"},
            {"title": "Model info", "method": "GET", "path": "/api/model", "anchor": "model-info"},
            {"title": "Model weights", "method": "GET", "path": "/api/model/weights", "anchor": "model-weights"},
            {"title": "Submit an update", "method": "POST", "path": "/api/updates", "anchor": "submit-an-update"},
            {"title": "Status", "method": "GET", "path": "/api/status", "anchor": "status"},
            {"title": "Close a round", "method": "POST", "path": "/api/admin/aggregate", "anchor": "close-a-round"},
        ]},
        {"slug": "deploy", "title": "Deploying"},
    ]},
    {"title": "Reference", "pages": [
        {"slug": "protocol", "title": "Bluetooth protocol"},
        {"slug": "cli", "title": "Command line tool"},
        {"slug": "testing", "title": "Testing without hardware"},
        {"slug": "limits", "title": "Limits"},
    ]},
    {"title": "Examples", "pages": [
        {"slug": "examples/minimal", "title": "Minimal"},
        {"slug": "examples/fall-detection", "title": "Fall detection"},
    ]},
]
