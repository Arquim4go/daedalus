use super::{bearer_token, find_headers_end, header_value, question_answer_input};

#[test]
fn every_static_asset_fits_the_asset_limit() {
    for asset in [
        include_str!("../../../remote/index.html"),
        include_str!("../../../remote/app.js"),
        include_str!("../../../remote/locales.js"),
        include_str!("../../../remote/app.css"),
    ] {
        assert!(asset.len() <= super::super::MAX_STATIC_ASSET);
    }
}
use crate::agents::handoff::{RemoteQuestion, RemoteQuestionOption};

#[test]
fn request_headers_end_is_detected_across_chunks() {
    assert_eq!(find_headers_end(b"GET / HTTP/1.1\r\n\r\nbody"), Some(14));
    assert_eq!(find_headers_end(b"GET / HTTP/1.1\r\n"), None);
}

#[test]
fn header_lookup_is_case_insensitive() {
    let head = "POST /api/pair HTTP/1.1\r\nContent-Length: 42\r\nAuthorization: Bearer abc";

    assert_eq!(header_value(head, "content-length"), Some("42".into()));
    assert_eq!(bearer_token(head), "abc");
}

#[test]
fn interactive_answers_become_terminal_navigation() {
    let questions = vec![RemoteQuestion {
        id: "scope".into(),
        header: "Scope".into(),
        question: "Which scope?".into(),
        multi_select: false,
        options: vec![
            RemoteQuestionOption {
                label: "Focused".into(),
                description: String::new(),
            },
            RemoteQuestionOption {
                label: "Broad".into(),
                description: String::new(),
            },
        ],
    }];
    let input = question_answer_input(&questions, &[vec![1]], &[]).expect("valid answer");
    assert!(input.ends_with("\x1b[B\r"));
    assert!(question_answer_input(&questions, &[vec![2]], &[]).is_err());
    assert!(question_answer_input(&questions, &[], &[]).is_err());
    let custom = question_answer_input(&questions, &[vec![]], &[Some("A custom scope".into())])
        .expect("custom answer");
    assert!(custom.ends_with("\x1b[B\x1b[B\rA custom scope\r"));
}

#[test]
fn resolves_relative_and_shared_root_remote_files() {
    let temp = std::env::temp_dir().join(format!(
        "daedalus-remote-file-test-{}",
        std::process::id()
    ));
    let img_dir = temp.join("Duskbound").join("capturas").join("aprovacao");
    std::fs::create_dir_all(&img_dir).expect("create temp dirs");
    let img_path = img_dir.join("classes.png");
    std::fs::write(&img_path, b"\x89PNG\r\n\x1a\n").expect("write png");

    let cwd_str = temp.to_string_lossy().into_owned();
    let resolved_from_cwd = super::api::resolve_remote_file_path(
        "Duskbound/capturas/aprovacao/classes.png",
        &cwd_str,
        &[],
    );
    assert_eq!(resolved_from_cwd, img_path);

    let resolved_from_root = super::api::resolve_remote_file_path(
        "/Duskbound/capturas/aprovacao/classes.png",
        "",
        &[cwd_str.clone()],
    );
    assert_eq!(resolved_from_root, img_path);

    let resolved_bare = super::api::resolve_remote_file_path("classes.png", &cwd_str, &[]);
    assert_eq!(resolved_bare, img_path);

    let extracted = super::api::extract_verified_media(
        &format!(
            "Ficou pronto: [Coroa](<{}>) e tambem `classes.png`.",
            img_path.to_string_lossy()
        ),
        &cwd_str,
        &[],
    );
    assert_eq!(extracted.len(), 1);
    assert_eq!(
        extracted[0].get("name").and_then(|v| v.as_str()),
        Some("classes.png")
    );

    let encoded_path = img_path.to_string_lossy().replace(' ', "%20");
    let resolved_encoded = super::api::resolve_remote_file_path(&encoded_path, &cwd_str, &[]);
    assert_eq!(resolved_encoded, img_path);

    let _ = std::fs::remove_dir_all(&temp);
}
