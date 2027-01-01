import SwiftUI

struct StudyHeader: View {
    let area: StudyArea
    let sidebar: (() -> Void)?
    let settings: (() -> Void)?
    let search: (() -> Void)?
    let create: () -> Void
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize = 39.0

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                heading.fixedSize()
                Spacer(minLength: 4)
                tools
            }
            VStack(alignment: .leading, spacing: 0) {
                heading
                tools.frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.horizontal, settings == nil ? 28 : 19)
        .padding(.top, 6).padding(.bottom, 14)
    }

    private var heading: some View {
        Text(area.rawValue).font(.system(size: min(titleSize, 54), weight: .bold, design: .serif))
            .foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
    }

    private var tools: some View {
        HStack(spacing: 8) {
            if let sidebar {
                Button(action: sidebar) { Image(systemName: "sidebar.left").frame(width: 44, height: 44) }
                    .accessibilityLabel("Show sidebar")
            }
            if let search {
                Button(action: search) { Image(systemName: "magnifyingglass").frame(width: 44, height: 44) }
                    .accessibilityLabel("Find an idea")
            }
            if let settings {
                Button(action: settings) { Image(systemName: "gearshape").frame(width: 44, height: 44) }
                    .accessibilityLabel("Settings")
            }
            Button(action: create) {
                Image(systemName: "plus").fontWeight(.semibold)
                    .foregroundStyle(StudyStyle.onAccent)
                    .frame(width: 38, height: 38).background(StudyStyle.accent, in: Circle())
                    .frame(width: 44, height: 44)
            }.accessibilityLabel("Start session")
        }.font(.system(size: 24)).foregroundStyle(StudyStyle.ink).buttonStyle(.plain)
    }
}

struct StudyTabs: View {
    let current: StudyArea
    let select: (StudyArea) -> Void
    var body: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 0) {
                ForEach(StudyArea.allCases) { area in
                    let selected = current == area
                    Button { select(area) } label: {
                        VStack(spacing: 4) {
                            Image(systemName: area.icon).font(.title3).accessibilityHidden(true)
                            Text(area.rawValue).font(.caption.weight(selected ? .bold : .medium))
                        }.frame(maxWidth: .infinity, minHeight: 52).contentShape(Rectangle())
                    }.foregroundStyle(selected ? StudyStyle.accent : StudyStyle.secondary)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }.dynamicTypeSize(...DynamicTypeSize.xxLarge).padding(.vertical, 3)
        }.background(StudyStyle.paper)
    }
}

struct StudySidebar<Recent: View>: View {
    let selected: StudyArea?
    let select: (StudyArea) -> Void
    let hide: () -> Void
    let settings: () -> Void
    @ViewBuilder let recent: () -> Recent

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 7) {
                Image(systemName: "sparkle").foregroundStyle(StudyStyle.gold).accessibilityHidden(true)
                Text("Learning Harness").font(.system(.headline, design: .serif, weight: .bold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button(action: hide) { Image(systemName: "sidebar.left").frame(width: 44, height: 44) }
                    .accessibilityLabel("Hide sidebar")
            }.padding(.top, 10).padding(.bottom, 14).padding(.leading, 14)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(StudyArea.allCases) { area in
                        Button { select(area) } label: {
                            Label(area.rawValue, systemImage: area.icon)
                                .font(.headline).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                                .padding(.horizontal, 14).contentShape(Rectangle())
                        }
                        .foregroundStyle(selected == area ? StudyStyle.accent : StudyStyle.ink)
                        .background(selected == area ? StudyStyle.mint : Color.clear, in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityAddTraits(selected == area ? .isSelected : [])
                    }
                    Divider().padding(.vertical, 15)
                    Text("Recent sessions").font(.subheadline.weight(.semibold))
                        .foregroundStyle(StudyStyle.secondary).padding(.leading, 12).padding(.bottom, 5)
                        .accessibilityAddTraits(.isHeader)
                    recent()
                }
            }
            Divider()
            Button(action: settings) {
                Label("Settings", systemImage: "gearshape").font(.headline)
                    .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
                    .padding(.horizontal, 14).contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain).foregroundStyle(StudyStyle.ink)
        .padding(.horizontal, 14).background(StudyStyle.paper)
        .toolbar(.hidden, for: .navigationBar)
        .navigationSplitViewColumnWidth(min: 260, ideal: 300, max: 380)
    }
}

struct PracticeChoice: View {
    let cover: StudyCover
    let title: String
    let detail: String
    var badge = false
    var loading = false
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                if !type.isAccessibilitySize { StudyStamp(cover: cover, size: 54) }
                VStack(alignment: .leading, spacing: 5) {
                    Text(title).font(.headline).foregroundStyle(StudyStyle.ink)
                    if badge { StudyBadge(text: detail) }
                    else { Text(detail).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
                }
                Spacer(minLength: 0)
                if loading { ProgressView() } else { StudyChevron() }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 17).frame(minHeight: 96)
            .overlay(alignment: .top) { Rectangle().fill(StudyStyle.ink.opacity(0.16)).frame(height: 0.5) }
            .contentShape(Rectangle())
        }.buttonStyle(.plain).multilineTextAlignment(.leading)
    }
}
