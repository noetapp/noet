//! Where the main window opens: its usual size, smaller where the screen's work area (the screen
//! less the taskbar, menu bar or panels) cannot hold it, and centred in that area.

const SIZE: (f64, f64) = (1200.0, 820.0);
const MIN: (f64, f64) = (420.0, 480.0);
/// The title bar and borders, which an inner size leaves out.
const FRAME: (f64, f64) = (16.0, 48.0);

#[derive(Debug, PartialEq)]
pub struct Fit {
    pub size: (f64, f64),
    pub min: (f64, f64),
    pub position: Option<(f64, f64)>,
}

/// `area` is the work area as (x, y, width, height) in logical pixels; None when no screen is reported.
pub fn fit(area: Option<(f64, f64, f64, f64)>) -> Fit {
    let Some((x, y, w, h)) = area else {
        return Fit { size: SIZE, min: MIN, position: None };
    };
    let size = (SIZE.0.min(w - FRAME.0).floor(), SIZE.1.min(h - FRAME.1).floor());
    // a minimum larger than the window would push it off the screen again
    let min = (MIN.0.min(size.0), MIN.1.min(size.1));
    let position = (x + ((w - size.0 - FRAME.0) / 2.0).floor(), y + ((h - size.1 - FRAME.1) / 2.0).floor());
    Fit { size, min, position: Some(position) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_screen_keeps_the_usual_size_centred() {
        let f = fit(Some((0.0, 0.0, 1920.0, 1032.0)));
        assert_eq!(f, Fit { size: (1200.0, 820.0), min: (420.0, 480.0), position: Some((352.0, 82.0)) });
    }

    #[test]
    fn a_1280x800_screen_with_a_taskbar_holds_the_whole_window() {
        let f = fit(Some((0.0, 0.0, 1280.0, 752.0)));
        assert_eq!(f, Fit { size: (1200.0, 704.0), min: (420.0, 480.0), position: Some((32.0, 0.0)) });
    }

    #[test]
    fn a_work_area_that_does_not_start_at_the_corner() {
        // 1366x768 scaled, menu bar above
        let f = fit(Some((0.0, 25.0, 1093.0, 500.0)));
        assert_eq!(f, Fit { size: (1077.0, 452.0), min: (420.0, 452.0), position: Some((0.0, 25.0)) });
    }

    #[test]
    fn no_screen_reported() {
        assert_eq!(fit(None), Fit { size: (1200.0, 820.0), min: (420.0, 480.0), position: None });
    }
}
