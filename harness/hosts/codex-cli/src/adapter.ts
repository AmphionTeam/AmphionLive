    if (!credential)
      throw new Error(
        `ChatGPT voice login is required: run ${CODEX_FILE_LOGIN} (LiveCode reads auth.json in CODEX_HOME, not the keyring), or configure another voice frontend with $live config.`
      );

/** The Codex CLI sign-in that stores its login where LiveCode reads it. */
const CODEX_FILE_LOGIN = 'codex -c \'cli_auth_credentials_store="file"\' login';
