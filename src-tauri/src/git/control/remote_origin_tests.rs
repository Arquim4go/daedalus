use super::strip_url_credentials;

#[test]
fn tokens_embedded_in_https_remotes_are_dropped() {
    assert_eq!(
        strip_url_credentials("https://kc1t:ghp_secret@github.com/Kc1t/daedalus.git"),
        "https://github.com/Kc1t/daedalus.git"
    );
    assert_eq!(
        strip_url_credentials("https://github.com/Kc1t/daedalus"),
        "https://github.com/Kc1t/daedalus"
    );
}

#[test]
fn scp_style_remotes_are_left_alone() {
    assert_eq!(
        strip_url_credentials("git@github.com:Kc1t/daedalus.git"),
        "git@github.com:Kc1t/daedalus.git"
    );
}
