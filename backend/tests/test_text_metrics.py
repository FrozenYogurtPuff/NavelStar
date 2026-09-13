from backend.text_metrics import manuscript_character_count


def test_manuscript_character_count_matches_javascript_whitespace_set() -> None:
    javascript_whitespace = (
        "\t\n\v\f\r "
        "\u00a0\u1680"
        "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
        "\u2028\u2029\u202f\u205f\u3000\ufeff"
    )
    assert manuscript_character_count(f"甲{javascript_whitespace}乙丙") == 3
    assert manuscript_character_count("甲\x1c\x1d\x1e\x1f乙") == 6
