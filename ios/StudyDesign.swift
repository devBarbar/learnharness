import SwiftUI

/// The canvas follows the shared appearance preference. The engraved banners
/// always have light lettering, including when the rest of the app is dark.
enum StudyStyle {
    static let paper = adaptive(0xFAF9F5, 0x0F1E22)
    static let surface = adaptive(0xFFFFFF, 0x1B3035)
    static let ink = adaptive(0x102F36, 0xF5F4ED)
    static let secondary = adaptive(0x566367, 0xB8CACB)
    static let accent = adaptive(0x00665F, 0x80DFCB)
    static let onAccent = adaptive(0xFFFFFF, 0x043732)
    static let mint = adaptive(0xD6EFE5, 0x194840)
    static let wash = adaptive(0xE7F4EE, 0x163932)
    static let field = adaptive(0xEEEFEA, 0x22363B)
    static let gold = adaptive(0xA96911, 0xFFD188)
    static let night = Color(red: 0.005, green: 0.21, blue: 0.21)

    static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
}

/// Row-major positions in the bundled 4 by 4 print sheet. Session titles are
/// matched locally. No learner data is sent out to make artwork.
enum StudyCover: Int, CaseIterable {
    case moon, wave, curve, cell
    case cards, pencil, mixed, stars
    case book, history, leaf, circuit
    case peaks, compass, globe, nib

    private static let subjects: [(Self, [String])] = [
        (.wave, ["wave", "welle", "schall", "acoustic", "sound", "ocean", "fluid"]),
        (.cell, ["cell", "zell", "biolog", "genet", "dna", "mediz", "anatom", "chem"]),
        (.leaf, ["botan", "plant", "pflanz", "ökolog", "ecolog"]),
        (.moon, ["orbit", "moon", "mond", "gravity", "gravitation", "astro", "physic", "physik", "mechanik"]),
        (.curve, ["math", "algebra", "limit", "calculus", "integral", "deriv", "analys", "statist", "geomet", "funktion", "gleichung"]),
        (.circuit, ["comput", "code", "coding", "program", "informati", "algorith", "software", "python", "swift", "elektr", "machine learn"]),
        (.history, ["hist", "geschicht", "politik", "philosoph", "ancient", "recht"]),
        (.globe, ["geogra", "erdkund", "world", "climat", "klima"]),
        (.nib, ["writ", "schreib", "gramm", "vocab", "vokab", "languag", "sprach", "engl", "deutsch", "literatur"])
    ]

    static func subject(_ title: String, id: String) -> Self {
        let subject = title.lowercased()
        if let match = subjects.first(where: { $0.1.contains(where: subject.contains) }) { return match.0 }
        // Swift's hashValue is different each launch. Keep neutral covers stable.
        let neutral: [Self] = [.book, .stars, .peaks, .compass, .mixed, .pencil]
        let index = id.utf8.reduce(0) { ($0 &* 31) &+ UInt($1) }
        return neutral[Int(index % UInt(neutral.count))]
    }
}

struct StudyStamp: View {
    let cover: StudyCover
    var size: CGFloat = 56

    // The tiles share the same backing store. Inset a few pixels so that no
    // neighboring engraving shows through the rounded corners at any scale.
    private static let tiles: [CGImage?] = {
        guard let print = UIImage(named: "StudyPlates")?.cgImage else { return [] }
        let side = CGFloat(print.width) / 4
        return StudyCover.allCases.map { cover in
            let tile = CGRect(x: CGFloat(cover.rawValue % 4) * side, y: CGFloat(cover.rawValue / 4) * side,
                              width: side, height: side)
            return print.cropping(to: tile.insetBy(dx: 4, dy: 4))
        }
    }()

    var body: some View {
        Group {
            if Self.tiles.indices.contains(cover.rawValue), let image = Self.tiles[cover.rawValue] {
                Image(decorative: image, scale: 1).resizable().interpolation(.high)
            } else {
                Image(systemName: "book.closed").foregroundStyle(StudyStyle.accent)
            }
        }
        .frame(width: size, height: size)
        .background(StudyStyle.field)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
        .accessibilityHidden(true)
    }
}

struct StudySearch: View {
    let prompt: String
    @Binding var text: String
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass").accessibilityHidden(true)
            TextField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(StudyStyle.secondary)).foregroundStyle(StudyStyle.ink)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.search).focused($focused)
            if !text.isEmpty {
                Button { text = ""; focused = true } label: {
                    Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("Clear search")
            }
        }
        .foregroundStyle(StudyStyle.secondary)
        .padding(.leading, 14).padding(.trailing, text.isEmpty ? 14 : 0)
        .frame(minHeight: 46).background(StudyStyle.field, in: RoundedRectangle(cornerRadius: 16))
        .contentShape(Rectangle()).onTapGesture { focused = true }
    }
}

struct StudyBadge: View {
    let text: String
    var active = true
    var body: some View {
        Text(text).font(.subheadline.weight(.semibold)).monospacedDigit()
            .foregroundStyle(active ? StudyStyle.accent : StudyStyle.secondary)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(active ? StudyStyle.mint : StudyStyle.field, in: Capsule())
    }
}

struct StudyChevron: View {
    var body: some View {
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
            .foregroundStyle(StudyStyle.secondary.opacity(0.75)).accessibilityHidden(true)
    }
}

struct StudyButtonStyle: ButtonStyle {
    var outlined = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(outlined ? StudyStyle.accent : StudyStyle.onAccent)
            .background(outlined ? Color.clear : StudyStyle.accent, in: RoundedRectangle(cornerRadius: 16))
            .overlay {
                if outlined { RoundedRectangle(cornerRadius: 16).strokeBorder(StudyStyle.accent.opacity(0.45)) }
            }
            .contentShape(Rectangle())
            .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.45)
    }
}

/// Measure the live text first. In a narrow column or at very large sizes the
/// text gets the entire banner and the illustration steps out of the way.
private struct BannerColumn: Layout {
    let illustrated: Bool
    private func column(_ width: CGFloat) -> CGFloat { illustrated ? width * 0.615 : width }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 340
        let text = subviews[0].sizeThatFits(.init(width: min(column(width), width), height: nil))
        return CGSize(width: width, height: text.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: .init(width: min(column(bounds.width), bounds.width), height: nil))
    }
}

struct StudyBanner<Content: View>: View {
    var cards = false
    var longCopy = false
    @ViewBuilder let content: () -> Content
    @Environment(\.horizontalSizeClass) private var horizontal
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let illustrated = type <= .xxLarge && !longCopy
        let wide = horizontal == .regular
        BannerColumn(illustrated: illustrated) {
            content().fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(.white).multilineTextAlignment(.leading)
        .padding(wide ? 30 : 20).padding(.vertical, wide && !cards ? 12 : 0)
        .padding(.bottom, illustrated ? (wide ? 22 : 10) : 0)
        .background {
            if illustrated {
                GeometryReader { geo in
                    let width = min(geo.size.width * 1.10, geo.size.height * 2.45)
                    Image(cards ? "CardHorizon" : "LunarHorizon").resizable().scaledToFit()
                        .frame(width: width)
                        .overlay(alignment: .top) {
                            // Blend the horizon into the plain background on taller banners.
                            if width < geo.size.height * 2.45 {
                                LinearGradient(colors: [StudyStyle.night, StudyStyle.night.opacity(0)],
                                               startPoint: .top, endPoint: .bottom).frame(height: 12)
                            }
                        }
                        .mask(LinearGradient(stops: [.init(color: .clear, location: 0),
                                                     .init(color: .black, location: 0.16)],
                                             startPoint: .leading, endPoint: .trailing))
                        .frame(width: geo.size.width, height: geo.size.height, alignment: .bottomTrailing)
                        .accessibilityHidden(true)
                }
            }
        }
        .background(StudyStyle.night)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

struct BannerAction: View {
    let text: String
    var icon = "arrow.right"
    var loading = false
    var body: some View {
        HStack(spacing: 9) {
            if loading { ProgressView().tint(StudyStyle.night) }
            else { Image(systemName: icon).accessibilityHidden(true) }
            Text(text)
        }.font(.headline).multilineTextAlignment(.leading)
            .foregroundStyle(StudyStyle.night).padding(.horizontal, 18)
            .padding(.vertical, 8).frame(minHeight: 44).background(.white, in: Capsule())
    }
}
