# AmphionLive Web

Make your first voice call from a browser on your computer.

## Run it

After [installation](../from-source.md#install-with-the-script), run this command in a terminal.

```bash
amphionlive
```

Keep the terminal open. If your browser doesn’t open, click the **Local setup** link in the terminal. Keep that link private.

## Connect a model

Already connected? [Start a conversation](#start-a-conversation).

1. Open **Settings → Audio front end**.
2. Hover over **AmphionLive-1.0** and click **Edit**.
3. Choose your **Endpoint**. To paste a WebSocket address, select **Another address…**.
4. Enter your **Authorization key** if required and click **Save**.

<p align="center">
  <img src="../../assets/web/model.png" width="820" alt="Settings with Audio front end selected and Edit on the AmphionLive-1.0 card.">
</p>

Need an address and key? Follow the [free FourHz API guide](../fourhz.md).

## Start a conversation

Open **Chat**. For voice only, leave **Delegation ability** off. Click **Start conversation** and allow microphone access.

<p align="center">
  <img src="../../assets/web/call.png" width="820" alt="Local Chat with the Delegation ability switch and call controls.">
</p>

Ask “What’s the capital of France?” You should hear “Paris.” Click **End** to hang up.
