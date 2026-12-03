from fedserver import create_app

app = create_app()

if __name__ == "__main__":
    # 0.0.0.0 so phones on the same Wi-Fi can reach the server.
    app.run(host="0.0.0.0", port=5000)
