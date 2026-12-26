use super::strip_url_credentials;

#[test]
fn tokens_embedded_in_https_remotes_are_dropped() {
    assert_eq!(
        strip_url_credentials("https://arquimago:ghp_secret@github.com/Arquim4go/daedalus.git"),
        "https://github.com/Arquim4go/daedalus.git"
    );
    assert_eq!(
        strip_url_credentials("https://github.com/Arquim4go/daedalus"),
        "https://github.com/Arquim4go/daedalus"
    );
}

#[test]
fn scp_style_remotes_are_left_alone() {
    assert_eq!(
        strip_url_credentials("git@github.com:Arquim4go/daedalus.git"),
        "git@github.com:Arquim4go/daedalus.git"
    );
}
