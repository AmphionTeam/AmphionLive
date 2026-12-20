# Make your first call with the free FourHz API

FourHz runs AmphionLive-1.0 for you. You can skip the GPU setup and model downloads.

1. **Get a key.** Open the [live demo](https://amphionlive.github.io/), select **API**,
   then **Get your free API key**. Keep this tab open. It shows your WebSocket address
   and a secret key called **SK**.
2. **Open AmphionLive on your computer.** After [installation](from-source.md#install-with-the-script),
   run this command in a terminal and open the local link it prints.

   ```bash
   amphionlive
   ```

3. **Connect the two tabs.** In the local tab, open
   **Settings → Audio front end → AmphionLive-1.0 → Edit**.
   Choose the FourHz address shown in the demo tab. Click **Copy SK** in the demo tab,
   paste it into **Authorization key** in the local tab, and save.
4. **Try a call.** In the local tab, open **Chat → Start conversation**, allow microphone
   access, and say “What’s the capital of France?” You should hear the answer and see it
   in the chat.

If the connection fails, check that the address and key came from the same demo tab.
Keep your SK private.
