package it.komgareader.app;

/** Errore da mostrare così com'è all'utente (in italiano). */
final class UserException extends Exception {
    final String code;

    UserException(String message) {
        this(message, null);
    }

    UserException(String message, String code) {
        super(message);
        this.code = code;
    }
}
